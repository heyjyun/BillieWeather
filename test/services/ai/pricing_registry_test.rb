require "test_helper"
require_relative "../../support/billie_method_stub"

# Production AI runs without hand-entered prices or fixed limits: the registry seeds prices, unknown prices are
# tracked rather than blocking, and layer limits are optional (0 or blank means no limit).
class Ai::PricingRegistryTest < ActiveSupport::TestCase
  include BillieMethodStub

  test "sync seeds every registry model, keeps admin edits, and FORCE resets them" do
    assert_equal %w[created], Ai::PricingRegistry.sync!.map(&:last).uniq
    assert_equal Ai::PricingRegistry::ENTRIES.size, Ai::ModelPrice.where(managed: true, active: true).count
    edited = Ai::ModelPrice.find_by!(provider: "gemini", model: "gemini-3.1-flash-lite")
    edited.update!(input_micros_per_mtok: 1)
    assert_equal %w[kept], Ai::PricingRegistry.sync!.map(&:last).uniq
    assert_equal 1, edited.reload.input_micros_per_mtok
    Ai::PricingRegistry.sync!(overwrite: true)
    assert_equal 250_000, edited.reload.input_micros_per_mtok
  end

  test "sync also prices deployment-pinned models by family" do
    rows = Ai::PricingRegistry.sync!(extra: [["gemini", "gemini-9.9-flash"], ["gemini", "gemini-9-pro"], ["openai", "unknown"]])
    assert_includes rows, ["gemini", "gemini-9.9-flash", "created"]
    assert_equal [1_500_000, 7_500_000], Ai::ModelPrice.find_by!(model: "gemini-9.9-flash").then { [it.input_micros_per_mtok, it.output_micros_per_mtok] }
    assert_equal 4_000_000, Ai::ModelPrice.find_by!(model: "gemini-9-pro").input_micros_per_mtok
    refute Ai::ModelPrice.exists?(provider: "openai", model: "unknown")
  end

  test "cost falls back to the registry when no row is stored, but respects a deactivated row" do
    assert_equal 1750, Ai::ModelPrice.cost_micros(provider: "gemini", model: "gemini-3.1-flash-lite", input_tokens: 1000, output_tokens: 1000)
    assert_equal 1750, Ai::ModelPrice.cost_micros(provider: "gemini", model: "gemini-7-flash-lite", input_tokens: 1000, output_tokens: 1000)
    assert_nil Ai::ModelPrice.cost_micros(provider: "openai", model: "mystery", input_tokens: 1000, output_tokens: 1000)
    Ai::ModelPrice.create!(provider: "gemini", model: "gemini-3.1-flash-lite", input_micros_per_mtok: 0, output_micros_per_mtok: 0, active: false)
    assert_nil Ai::ModelPrice.cost_micros(provider: "gemini", model: "gemini-3.1-flash-lite", input_tokens: 1000, output_tokens: 1000)
    refute Ai::ModelPrice.priced?("gemini", "gemini-3.1-flash-lite")
    assert Ai::ModelPrice.priced?("gemini", "gemini-3.6-flash")
  end

  test "unpriced managed usage is listed for administrators" do
    user = create(:onboarded_user)
    user.ai_usage_events.create!(route: "managed", provider: "openai", model: "mystery", task: "chat", status: "ok", created_at: Time.current)
    user.ai_usage_events.create!(route: "managed", provider: "gemini", model: "gemini-3.6-flash", task: "chat", status: "ok", created_at: Time.current)
    assert_equal [{provider: "openai", model: "mystery", requests: 1}], Ai::PricingRegistry.unpriced_usage
  end

  test "a spending cap with an unknown price tracks the request instead of refusing it, unless configured to block" do
    preference = Struct.new(:monthly_token_limit, :monthly_spend_limit_micros).new(nil, 1_000_000)
    user = create(:onboarded_user)
    assert_nil Ai::Limits.check!(user, preference, proposed: {tokens: 10, cost_micros: nil})
    with_env("BILLIE_AI_BLOCK_UNPRICED" => "1") do
      assert_equal :blocked_by_policy, assert_raises(Ai::Error) { Ai::Limits.check!(user, preference, proposed: {tokens: 10, cost_micros: nil}) }.code
    end
  end

  test "layer limits of zero or blank mean no limit; positive values still apply" do
    events = Ai::UsageEvent.all
    assert_nil Ai::CredentialRegistry.check_budget!(events, {"monthly_requests" => 0, "monthly_tokens" => 0, "monthly_cost_micros" => 0}, {tokens: 10**9, cost_micros: nil})
    assert_nil Ai::CredentialRegistry.check_budget!(events, {"monthly_requests" => nil, "monthly_tokens" => nil, "monthly_cost_micros" => nil}, {tokens: 1, cost_micros: 1})
    assert_equal :limit_reached, assert_raises(Ai::Error) { Ai::CredentialRegistry.check_budget!(events, {"monthly_tokens" => 5}, {tokens: 10, cost_micros: 0}) }.code
    assert_equal 0, Ai::LayerConfig.defaults("S3")["requests_per_minute"]
  end

  test "Production AI is on by default and BILLIE_PRODUCTION_AI_LIVE=0 is the off switch" do
    stub_method(Ai::LayerConfig, :environment, "production") do
      with_env("BILLIE_PRODUCTION_AI_LIVE" => nil) { assert Ai::CredentialRegistry.live_enabled? }
      with_env("BILLIE_PRODUCTION_AI_LIVE" => "1") { assert Ai::CredentialRegistry.live_enabled? }
      with_env("BILLIE_PRODUCTION_AI_LIVE" => "0") { refute Ai::CredentialRegistry.live_enabled? }
    end
  end

  test "Production entitlements no longer require a cost cap or a stored price" do
    Ai::Plan.ensure_defaults!
    user = create(:onboarded_user)
    target = Struct.new(:model, :processor).new("gemini-3.6-flash", "gemini")
    stub_method(Rails.env, :production?, true) do
      assert_nil Ai::Entitlements.check!(user, target, proposed: {tokens: 100, cost_micros: nil})
    end
  end

  private

  def with_env(values)
    previous = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| ENV[key] = value }
    yield
  ensure
    previous.each { |key, value| ENV[key] = value }
  end
end
