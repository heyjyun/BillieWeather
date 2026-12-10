require "test_helper"

# VL2-b adversarial: row 22. Other paths that delete a recurring rule linked from a fixed-asset cash flow
# (and from a transaction through the composite owner FK).
class Vl2bRecurringRuleFkPathsTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @rule = @user.finance_recurring_rules.create!(name: "Synthetic insurance", frequency: "yearly", interval: 1, start_on: @user.finance_today,
      template: {"kind" => "expense", "amount" => "1800"})
    asset = Finance::FixedAsset.create!(user: @user, name: "Synthetic condo", category: "real_estate", usage: "income_producing",
      currency: "USD", purchase_price: 420_000, acquired_on: Date.new(2019, 5, 1), ownership_percent: 100)
    @flow = Finance::FixedAssetCashFlow.create!(user: @user, fixed_asset: asset, kind: "insurance", amount: 1800, frequency: "annually",
      next_due_on: @user.finance_today + 5, recurring_rule: @rule)
  end

  test "Finance::DataDeletion with a linked rule" do
    Finance::DataDeletion.call(user: @user)
    refute Finance::RecurringRule.exists?(@rule.id)
    refute Finance::FixedAssetCashFlow.exists?(@flow.id)
  end

  test "User#destroy with a linked rule (has_many :finance_recurring_rules, dependent: :delete_all)" do
    @user.reload.destroy!
    refute User.exists?(@user.id)
  end

  test "AccountDeletion with a linked rule" do
    result = AccountDeletion.new(@user, password: nil, confirmation: @user.email)
    result.define_singleton_method(:password_required?) { false }
    result.call
    refute User.exists?(@user.id), "user still present: #{result.inspect[0, 300]}"
  end

  test "rule.delete (no callbacks) is what an SQL bulk path would do" do
    assert_raises(ActiveRecord::InvalidForeignKey) { Finance::RecurringRule.where(id: @rule.id).delete_all }
  end
end
