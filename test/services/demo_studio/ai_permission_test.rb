require "test_helper"
require "support/admin_test_helpers"

# DemoStudio::AiPermission: a Demo workspace follows its operator's BillieWeather AI decisions (consent, switches,
# Ask Billie's data permission), so AI Insight and Ask Billie work in every workspace without configuring each one.
# Only the decisions move; limits and metering stay the workspace's.
class DemoStudio::AiPermissionTest < ActiveSupport::TestCase
  include AdminTestHelpers

  setup do
    @operator = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    grant_admin!(@operator)
    @workspace = DemoStudio::Workspace.create!(owner: @operator, owner_finance_uid: @operator.finance_owner_uid, name: "D1 Library",
      profile_key: "library:D1", seed: 1, months: 2, base_currency: "USD", as_of: Date.new(2026, 11, 30), status: "ready")
    @synthetic = DemoStudio::Workspaces.provision_user!(@workspace, owner: @operator)
    @person = create(:onboarded_user, usage_region: "US")
  end

  test "the operator decides for its workspaces; everyone else decides for themselves" do
    assert_equal @operator, DemoStudio::AiPermission.decider(@synthetic)
    assert_equal @operator, DemoStudio::AiPermission.decider(@operator)
    assert_equal @person, DemoStudio::AiPermission.decider(@person)
  end

  test "an operator who is no longer authorized decides nothing for the workspace" do
    ENV["BILLIE_ADMIN_OWNER_IDS"] = ""
    assert_equal @synthetic, DemoStudio::AiPermission.decider(@synthetic)
  end

  test "Ask Billie's data permission follows the operator, and a decision made inside the workspace is the operator's" do
    assert_equal "not_configured", Finance::AskBilliePermission.state(@synthetic)
    Finance::AskBilliePermission.update!(@operator, "allowed")
    assert Finance::AskBilliePermission.allowed?(@synthetic.reload)
    Finance::AskBilliePermission.update!(@synthetic, "denied")
    assert_equal "denied", @operator.reload.ask_billie_financial_access
    assert_nil @synthetic.reload.ask_billie_financial_access
  end

  test "managed AI consent comes from the operator, and the operator's off switch turns it off" do
    preference = Ai::Preference.for(@synthetic)
    target = Object.new
    def target.managed? = true
    def target.is_a?(klass) = klass == Ai::Router::Target || super
    def target.same_connection?(*) = true
    def target.tier = :s1

    # Not consented: blocked, even though the synthetic user's own switches are on by default.
    error = assert_raises(Ai::Error) { Ai::Policy.check!(@synthetic, preference, target) }
    assert_equal :blocked_by_policy, error.code

    @operator.update!(managed_ai_consented_at: Time.current)
    # Consent passes; what follows (service configuration, limits) is not this test's concern.
    outcome = begin
      Ai::Policy.check!(@synthetic, preference, target)
    rescue => error
      error
    end
    assert_not (outcome.is_a?(Ai::Error) && outcome.code == :blocked_by_policy), "the operator's consent applies to the workspace"

    Ai::Preference.create!(user: @operator, managed_ai_enabled: false)
    error = assert_raises(Ai::Error) { Ai::Policy.check!(@synthetic, preference, target) }
    assert_equal :blocked_by_policy, error.code
  end

  test "another person's consent never applies to a workspace" do
    @person.update!(managed_ai_consented_at: Time.current)
    assert_nil @synthetic.managed_ai_consented_at
    assert_equal @operator, DemoStudio::AiPermission.decider(@synthetic)
  end
end
