require "test_helper"
require "support/community_support_helpers"

# Support Admin › Command Intelligence: rules, lifecycle actions, evaluations, monitoring. Administrators only.
class CommandIntelligenceAdminTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers

  setup do
    # An administrator as User#developer? defines it (with two-factor while that is required, without once it is removed).
    @admin = create(:onboarded_user, usage_region: "US", **(User.respond_to?(:generate_otp_secret) ? {otp_secret: User.generate_otp_secret, otp_required_for_login: true} : {}))
    @person = create(:onboarded_user, usage_region: "US")
    BillieCommand::Learning::RuleRegistry.sync_seed!
  end

  teardown { BillieCommand::Learning::RuleRegistry.invalidate! }

  def as_admin(&block) = with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) {
    sign_in(@admin)
    block.call
  }

  test "ordinary people get a 404 for every page and action" do
    sign_in @person
    rule = BillieCommand::Rule.first
    get admin_command_intelligence_path
    assert_response :not_found
    get admin_command_intelligence_rule_path(rule)
    assert_response :not_found
    post admin_command_intelligence_rule_transition_path(rule), params: {to: "disabled", reason: "x"}
    assert_response :not_found
    post admin_command_intelligence_rule_rollback_path(rule), params: {reason: "x"}
    assert_response :not_found
    post admin_command_intelligence_evaluate_path
    assert_response :not_found
    post admin_command_intelligence_learn_path
    assert_response :not_found
    assert_equal "active", rule.reload.status
  end

  test "administrators see rules, evaluations and monitoring, and every action is recorded" do
    BillieCommand::RetentionRun.create!(status: "succeeded", counts: {"requests_deleted" => 0}, started_at: Time.current, finished_at: Time.current)
    as_admin do
      get admin_command_intelligence_path
      assert_response :success
      assert_select "[data-rules-table] tr[data-status='active']", minimum: 10
      assert_select "[data-learning-policy='false']"
      assert_select "[data-retention-status='succeeded']"
      post admin_command_intelligence_evaluate_path
      assert_redirected_to admin_command_intelligence_path(anchor: "ci-evals")
      follow_redirect!
      assert_select "[data-eval-runs] tr", minimum: 2
      assert_select "[data-eval='by_family']"
      rule = BillieCommand::Rule.find_by!(rule_key: "net_worth_query")
      get admin_command_intelligence_rule_path(rule)
      assert_response :success
      assert_select "[data-rule-history]"
      post admin_command_intelligence_rule_transition_path(rule), params: {to: "disabled", reason: ""}
      assert_equal "active", rule.reload.status, "a reason is required"
      post admin_command_intelligence_rule_transition_path(rule), params: {to: "disabled", reason: "testing a disable"}
      assert_equal "disabled", rule.reload.status
      event = rule.events.order(:id).last
      assert_equal [@admin.id, "testing a disable"], [event.actor_id, event.reason]
      post admin_command_intelligence_learn_path
      assert_response :see_other
    end
  end

  test "rollback restores the previous version of a rule" do
    rule = BillieCommand::Rule.find_by!(rule_key: "net_worth_query")
    definition = rule.definition.merge("any_keywords" => rule.definition["any_keywords"] + ["家底"])
    v2 = BillieCommand::Rule.create!(rule_key: rule.rule_key, version: 2, intent: rule.intent, locales: rule.locales, status: "eligible", risk_class: "read",
      definition: definition, definition_digest: BillieCommand::SystemOne::RuleDefinition.digest(definition), provenance: {"source" => "learned"})
    BillieCommand::Learning::RuleLifecycle.transition!(v2, "active", reason: "test", actor_id: @admin.id)
    as_admin do
      post admin_command_intelligence_rule_rollback_path(v2), params: {reason: "regression"}
      assert_redirected_to admin_command_intelligence_rule_path(rule)
    end
    assert_equal ["active", "disabled"], [rule.reload.status, v2.reload.status]
  end
end
