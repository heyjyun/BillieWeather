require "test_helper"
require_relative "../../support/billie_method_stub"
require_relative "../../support/managed_ai_helpers"

class Ai::CredentialRegistryTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers
  Registry = Ai::CredentialRegistry
  setup do
    @developer = create(:onboarded_user)
    @other = create(:onboarded_user)
  end

  def operator
    with_managed_env("BILLIE_ADMIN_OWNER_IDS" => @developer.finance_owner_uid) { yield }
  end

  def save(id = nil, secret = "synthetic-credential-not-for-inference")
    Registry.save(@developer, id: id, provider: "gemini", secret: secret, endpoint: nil, monthly_requests: 3)
  end

  def assign(tier, ref, cost: 0)
    Registry.assign(@developer, tier, ref: ref, model: "gemini-test", enabled: true,
      monthly_requests: 2, monthly_tokens: 10000, monthly_cost_micros: cost)
  end

  test "encrypted reference sharing, independent budgets, rotation and revocation" do
    operator do
      stub_method(Net::HTTP, :new, ->(*) { flunk "configuration attempted inference" }) do
        first = save
        second = save(nil, "different-synthetic-credential")
        assert_equal true, first[:has_secret]
        assert_nil first[:secret]
        row = Registry.records(@developer).find(first[:id])
        refute_includes row.secret_before_type_cast, row.api_key
        assert_equal "synthetic-credential-not-for-inference", row.api_key
        %w[S1 S2].each { |tier| assign(tier, first[:id]) }
        assign("S3", second[:id])
        %w[categorize insights].each { |task| assert_equal first[:id], Registry.override(@developer, task).sole.connection.id }
        assert_equal second[:id], Registry.override(@developer, "agent").sole.connection.id
        with_managed do
          assert Ai::Router.candidates(@developer, "insights").all?(&:managed?)
          assert_equal ["openai"], Ai::Router.candidates(@developer, "insights").map(&:processor)
        end
        target = Registry.override(@developer, "insights").sole
        assert_raises(Ai::Error) { Registry.check_override!(@developer, Ai::Preference.for(@developer), target,
          proposed: {tokens: 1, cost_micros: 1}, now: Time.current) }
        assert_raises(Ai::Error) { Registry.records(@other) }
        save(first[:id], "rotated-synthetic-credential")
        refute Ai::Preference.for(@developer).baie_layers["S1"]["enabled"]
        refute Ai::Preference.for(@developer).baie_layers["S2"]["enabled"]
        assert Ai::Preference.for(@developer).baie_layers["S3"]["enabled"]
        Registry.remove(@developer, second[:id])
        assert_nil Ai::Connection.find(second[:id]).api_key
        refute Ai::Preference.for(@developer).baie_layers["S3"]["enabled"]
        assert_empty @developer.ai_usage_events
      end
    end
  end

  test "a Development route requires an explicitly positive spend and token allowance" do
    with_managed do
      target = Ai::Router.candidates(@developer, "insights").sole
      stub_method(Ai::Managed, :development_infrastructure?, true) do
        with_managed_env("BILLIE_DEV_AI_LIVE" => "1", "BILLIE_DEVELOPMENT_OPENAI_API_KEY" => "fixture",
          "BILLIE_DEVELOPMENT_OPENAI_MODEL" => "managed-model") do
          pref = Ai::Preference.for(@developer)
          assert_equal :blocked_by_policy, assert_raises(Ai::Error) { Ai::Policy.check!(@developer, pref, target) }.code
          pref.update!(monthly_spend_limit_micros: 1000, monthly_token_limit: 1000)
          assert Ai::Policy.check!(@developer, pref, target)
        end
      end
    end
  end

  test "test transport refuses real inference sockets even with a configured fixture credential" do
    adapter = Ai::Adapters::OpenaiChat.new(provider: "gemini", model: "fixture", base_url: "https://example.invalid", api_key: "synthetic")
    connection = adapter.send(:connection, URI("https://example.invalid"), 1)
    assert_equal :blocked_by_policy, assert_raises(Ai::Error) { connection.send(:connect) }.code
  end

  test "developers cannot change or route through another developer's credential" do
    with_managed_env("BILLIE_ADMIN_OWNER_IDS" => [@developer, @other].map(&:finance_owner_uid).join(",")) do
      foreign = save[:id]
      assert_empty Registry.records(@other)
      assert_raises(ActiveRecord::RecordNotFound) { Registry.remove(@other, foreign) }
      assert_raises(ActiveRecord::RecordNotFound) do
        Registry.assign(@other, "S1", ref: foreign, model: "fixture", enabled: true,
          monthly_requests: 1, monthly_tokens: 1000, monthly_cost_micros: 0)
      end
      Ai::Preference.for(@other).update!(baie_layers: {"S1" => {"ref" => foreign, "enabled" => true}})
      assert_empty Ai::Router.candidates(@other, "categorize")
    end
  end

  test "keyless local providers require explicit assignment and keep separate circuit state" do
    operator do
      stub_method(Net::HTTP, :new, ->(*) { flunk "configuration attempted inference" }) do
        local = Registry.save(@developer, id: nil, provider: "ollama", secret: nil, endpoint: nil, monthly_requests: 2)
        refute local[:has_secret]
        assert_nil Registry.override(@developer, "insights")
        assign("S2", local[:id])
        target = Registry.override(@developer, "insights").sole
        assert target.local?
        assert_includes Ai::Gateway.circuit_key(target), "credential/#{local[:id]}"
      end
    end
  end

  test "managed references resolve only for the requested provider and environment" do
    values = {"BILLIE_AI_GEMINI_S1_CREDENTIAL_REF" => "shared", "BILLIE_TEST_AI_GEMINI_SHARED_SECRET" => "fixture-value",
              "BILLIE_AI_GEMINI_S2_CREDENTIAL_REF" => "missing", "BILLIE_PRODUCTION_AI_GEMINI_MISSING_SECRET" => "unusable-fixture"}
    with_managed_env(values) do
      stub_method(Ai::Managed, :server_credentials, {}) do
        assert_equal "fixture-value", Registry.managed_key("gemini", "S1")
        assert_nil Registry.managed_key("gemini", "S2")
        adapter = Ai::Managed.adapter(provider: "gemini", model: "fixture", tier: "S1")
        assert_equal "Bearer fixture-value", adapter.send(:headers)["Authorization"]
      end
    end
  end
end
