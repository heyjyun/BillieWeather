require "test_helper"
require_relative "../../support/managed_ai_helpers"

class Ai::RouterTest < ActiveSupport::TestCase
  include ManagedAiHelpers

  setup { @user = create(:onboarded_user) }

  test "general conversation selects the configured language tier and reasoning remains available for tool requests" do
    with_managed do
      assert_equal "S2", Ai::Router.tier(Ai::Tasks::CONVERSATION)
      assert_equal "S3", Ai::Router.tier(Ai::Tasks::AGENT)
    end
    with_managed(s2: nil) { assert_equal "S3", Ai::Router.tier(Ai::Tasks::CONVERSATION) }
  end

  test "unavailable_reason is :not_configured when no managed tier is configured at all" do
    assert_equal :not_configured, Ai::Router.unavailable_reason(@user, Ai::Tasks::INSIGHTS)
    refute Ai::Router.available?(@user, Ai::Tasks::INSIGHTS)
  end

  test "unavailable_reason is :blocked_by_policy when the user hasn't consented to managed AI" do
    with_managed do
      assert_equal :blocked_by_policy, Ai::Router.unavailable_reason(@user, Ai::Tasks::INSIGHTS)
      refute Ai::Router.available?(@user, Ai::Tasks::INSIGHTS)
    end
  end

  test "unavailable_reason is nil once the user has consented and a tier is configured" do
    consented = create(:onboarded_user, :with_managed_ai_consent)
    with_managed do
      assert_nil Ai::Router.unavailable_reason(consented, Ai::Tasks::INSIGHTS)
      assert Ai::Router.available?(consented, Ai::Tasks::INSIGHTS)
    end
  end

  test "unavailable_reason respects tools: true the same way allowed does" do
    consented = create(:onboarded_user, :with_managed_ai_consent)
    with_managed do
      # S3/Ai::Tasks::AGENT's fixture model may or may not declare tool support; either way the two
      # methods must agree with each other.
      reason = Ai::Router.unavailable_reason(consented, Ai::Tasks::AGENT, tools: true)
      available = Ai::Router.available?(consented, Ai::Tasks::AGENT, tools: true)
      assert_equal available, reason.nil?
    end
  end
end
