require "test_helper"
require_relative "../../support/managed_ai_helpers"

class Ai::LayerConfigTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  Config = Ai::LayerConfig

  def isolated(&block)
    Dir.mktmpdir do |dir|
      @dir = Pathname(dir)
      vault = Ai::LayerVault.new(root: @dir.join("data"), key_path: @dir.join("keys/master"))
      stub_method(Ai::LayerVault, :new, vault, &block)
    end
  end

  def settings(tier, secret)
    {"S1" => %w[decision gemini-decision-fixture], "S2" => %w[flash-lite gemini-fixture-flash-lite],
     "S3" => %w[pro gemini-fixture-pro]}.fetch(tier).then do |family, model|
      {"family" => family, "model" => model, "enabled" => true, "project" => "",
       "monthly_requests" => 100, "monthly_tokens" => 10000, "monthly_cost_micros" => 5000, "secret" => secret}
    end
  end

  test "empty slots ignore generic credentials and plans and never create plaintext or perform network IO" do
    isolated do
      with_managed_env("GEMINI_API_KEY" => "ignored-fixture", "OPENAI_API_KEY" => "ignored-fixture",
        "BILLIE_AI_ALLOW_FALLBACK" => "1", "BILLIE_AI_PROVIDERS" => "openai,gemini") do
        assert_empty Ai::Router.candidates(nil, Ai::Tasks::INSIGHTS)
        refute @dir.join("data").exist?
        Config::SYSTEMS.each_key { |tier| refute Config.metadata(tier)["configured"] }
      end
    end
  end

  test "separate encrypted slots, rotation, metadata and revocation survive a fresh reader" do
    isolated do
      Config::SYSTEMS.each_key { |tier| Config.update(tier, settings(tier, "opaque-fixture-#{tier}")) }
      refute_includes @dir.join("data/layers.json.enc").read, "opaque-fixture"
      assert_equal 0o600, @dir.join("keys/master").stat.mode & 0o777
      old = Config.target("S2")
      s3 = Config.target("S3")
      assert_equal "gemini_decisions", Config.target("S1").processor
      assert_instance_of Ai::Adapters::GeminiDecision, Config.target("S1").adapter
      refute_includes Config.metadata("S2").to_json, "opaque-fixture"
      assert_raises(Ai::Error) { Config.update("S2", {"secret" => "opaque-fixture-S3"}) }
      assert_equal old, Config.target("S2")
      Config.update("S2", {"secret" => "rotated-fixture"})
      assert_raises(Ai::Error) { old.adapter }
      assert_equal s3, Config.target("S3")
      Config.remove("S2")
      refute Config.target("S2")
      assert_equal "gemini-fixture-flash-lite", Config.metadata("S2")["model"]
      refute Config.metadata("S2")["configured"]
      assert_equal s3, Config.target("S3")
      Config.update("S2", settings("S2", "opaque-fixture-S2"))
      refute_equal old.revision, Config.target("S2").revision
      refute_equal Finance::AskBillie.routing_key(old), Finance::AskBillie.routing_key(Config.target("S2"))
      File.write(@dir.join("data/layers.json.enc"), "damaged")
      assert_nil Config.target("S1")
      assert_raises(Ai::Error) { Config.update("S3", settings("S3", "replacement")) }
    end
  end

  test "an existing insecure master key is refused before the first ciphertext is created" do
    isolated do
      dir = @dir.join("keys")
      dir.mkdir(0o700)
      key = dir.join("master")
      key.write(ActiveSupport::EncryptedFile.generate_key)
      key.chmod(0o644)
      assert_raises(Ai::Error) { Config.update("S1", settings("S1", "synthetic-test-secret")) }
      refute @dir.join("data/layers.json.enc").exist?
      key.chmod(0o600)
      dir.chmod(0o775)
      assert_raises(Ai::Error) { Config.update("S1", settings("S1", "synthetic-test-secret")) }
      refute @dir.join("data/layers.json.enc").exist?
    end
  end

  test "deployment file binding rotates without restart and conflicting keys fail closed" do
    isolated do
      file = @dir.join("mount")
      file.write("external-fixture")
      prefix = "BILLIE_TEST_BAIE_S3_"
      with_managed_env({prefix + "GEMINI_API_KEY_FILE" => file.to_s, prefix + "MODEL" => "gemini-fixture-pro",
                        prefix + "FAMILY" => "pro", prefix + "ENABLED" => "1"}.merge(Config::LIMITS.to_h { |k| [prefix + k.upcase, "100"] })) do
        previous = Config.target("S3")
        assert previous
        assert_raises(Ai::Error) { Config.update("S2", settings("S2", "external-fixture")) }
        assert_raises(Ai::Error) { Config.remove("S3") }
        file.write("rotated-external-fixture")
        refute_equal previous.revision, Config.target("S3").revision
        assert_raises(Ai::Error) { previous.adapter }
        Config.update("S2", settings("S2", "second-fixture"))
        file.unlink
        assert_nil Config.target("S3")
        assert Config.target("S2")
      end
    end
  end

  test "the worker resolves only its attested slot and rejects duplicate cloud bindings without seeing other keys" do
    isolated do
      file = @dir.join("registry")
      digest = Digest::SHA256.hexdigest("BAIE:test:synthetic-worker-key")
      entry = {"sha256" => digest, "generation" => SecureRandom.uuid}
      manifest = {"environment" => "test", "bindings" => {"S2" => entry}}
      file.write(manifest.to_json)
      prefix = "BILLIE_TEST_BAIE_S2_"
      with_managed_env({prefix + "GEMINI_API_KEY" => "synthetic-worker-key", prefix + "MODEL" => "gemini-fixture-flash-lite",
                        prefix + "ENABLED" => "1", "BILLIE_TEST_BAIE_KEY_REGISTRY_FILE" => file.to_s}.merge(Config::LIMITS.to_h { |k| [prefix + k.upcase, "10"] })) do
        stub_method(Config, :local_store?, false) do
          assert Config.target("S2")
          assert_nil Config.target("S3")
          file.write(manifest.deep_merge("bindings" => {"S3" => entry}).to_json)
          assert_nil Config.target("S2")
          file.write(manifest.merge("environment" => "production").to_json)
          assert_nil Config.target("S2")
          file.unlink
          assert_nil Config.target("S2")
        end
      end
    end
  end

  test "layer metadata cannot expose another slot's key" do
    isolated do
      Config.update("S1", settings("S1", "synthetic-gcp-project"))
      request = Ai::Request.new(task: Ai::Tasks::INSIGHTS, messages: [{role: "user", content: "Review synthetic-gcp-project now"}])
      error = assert_raises(Ai::Error) { Ai::Gateway.complete(user: nil, request: request) }
      assert_equal :sensitive_content, error.code
      assert_raises(Ai::Error) { Config.update("S2", settings("S2", "other-fixture").merge("project" => "synthetic-gcp-project")) }
      with_managed_env("BILLIE_TEST_BAIE_S2_MODEL" => "synthetic-gcp-project", "BILLIE_TEST_BAIE_S2_PROJECT" => "synthetic-gcp-project") do
        refute_includes Config.systems.to_json, "synthetic-gcp-project"
      end
    end
  end

  test "a shared managed slot enforces its ceiling across books while each tier remains independent" do
    isolated do
      first, second = create_list(:onboarded_user, 2)
      %w[S2 S3].each { |tier| Config.update(tier, settings(tier, "distinct-fixture-#{tier}").merge("requests_per_minute" => 1)) }
      s2, s3 = Config.target("S2"), Config.target("S3")
      now = Time.current
      first.ai_usage_events.create!(route: "managed", provider: "gemini", model: s2.model, task: Ai::Tasks::INSIGHTS,
        runtime_environment: "test", intelligence_layer: "S2", credential_reference: Config.reference("S2"), simulated: true,
        status: "reserved", created_at: now, accounted_tokens: 10, accounted_cost_micros: 20)
      error = assert_raises(Ai::Error) { Ai::CredentialRegistry.check_managed_limits!(second, s2, proposed: {tokens: 1, cost_micros: 1}, now: now) }
      assert_equal :rate_limited, error.code
      assert_nothing_raised { Ai::CredentialRegistry.check_managed_limits!(second, s3, proposed: {tokens: 1, cost_micros: 1}, now: now) }
      assert_equal 0, Ai::LayerMetrics.for(second, "S2")[:simulated]["requests"]
    end
  end

  test "systems enforce model families, independent caps and explicit enabling" do
    isolated do
      assert_raises(Ai::Error) { Config.update("S2", settings("S3", "synthetic-key")) }
      assert_raises(Ai::Error) { Config.update("S1", settings("S1", nil)) }
      # A zero cap is "no limit", not a refusal: limits are optional administrative settings.
      Config.update("S1", settings("S1", "synthetic-key").merge("monthly_cost_micros" => 0, "requests_per_minute" => 0))
      assert Config.target("S1")
      assert_raises(Ai::Error) { Config.update("S1", settings("S1", "synthetic-key").merge("monthly_cost_micros" => -1)) }
      Config.update("S1", settings("S1", "synthetic-key").merge("enabled" => false))
      assert_nil Config.target("S1")
    end
  end
end
