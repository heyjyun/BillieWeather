require "test_helper"

# Deleting a recurring rule that a fixed-asset expected cost was turned into used to fail on the composite
# (rule, owner) foreign key with a 500. The rule is deleted and the cost is unlinked (it keeps its owner).
class Finance::RecurringRulesControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    sign_in @user
  end

  def rule(name = "Synthetic insurance")
    @user.finance_recurring_rules.create!(name: name, frequency: "yearly", interval: 1, start_on: @user.finance_today,
      template: {"kind" => "expense", "amount" => "1800"})
  end

  def linked_rule
    rule.tap do |linked|
      asset = Finance::FixedAsset.create!(user: @user, name: "Synthetic condo", category: "real_estate", usage: "income_producing",
        currency: "USD", purchase_price: 420_000, acquired_on: Date.new(2019, 5, 1), ownership_percent: 100)
      @flow = Finance::FixedAssetCashFlow.create!(user: @user, fixed_asset: asset, kind: "insurance", amount: 1800, frequency: "annually",
        next_due_on: @user.finance_today + 5, recurring_rule: linked)
    end
  end

  test "HTML delete of a rule linked from a fixed-asset cost unlinks the cost and deletes the rule" do
    linked = linked_rule
    delete finance_recurring_rule_path(linked)
    assert_redirected_to finance_recurring_rules_path
    refute Finance::RecurringRule.exists?(linked.id)
    @flow.reload
    assert_nil @flow.recurring_rule_id
    assert_equal @user.id, @flow.user_id
  end

  test "JSON delete of a rule linked from a fixed-asset cost returns no content" do
    linked = linked_rule
    delete finance_recurring_rule_path(linked), as: :json
    assert_response :no_content
    refute Finance::RecurringRule.exists?(linked.id)
    assert_nil @flow.reload.recurring_rule_id
  end

  test "HTML and JSON delete of an unlinked rule" do
    first = rule("Synthetic gym")
    second = rule("Synthetic streaming")
    delete finance_recurring_rule_path(first)
    assert_redirected_to finance_recurring_rules_path
    delete finance_recurring_rule_path(second), as: :json
    assert_response :no_content
    refute Finance::RecurringRule.exists?(id: [first.id, second.id])
  end
end
