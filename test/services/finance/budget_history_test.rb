require "test_helper"

# Mirrors packages/finance-core/test/budgetHistory.test.ts (pure parts) and covers closing periods.
class Finance::BudgetHistoryTest < ActiveSupport::TestCase
  H = Finance::BudgetHistory

  test "rows and comparisons" do
    records = [
      {from: Date.new(2026, 9, 1), to: Date.new(2026, 9, 30), planned: 500.to_d, spent: 400.to_d, closed: true},
      {from: Date.new(2026, 10, 1), to: Date.new(2026, 10, 31), planned: 500.to_d, carried_in: 100.to_d, spent: 450.to_d, closed: true},
      {from: Date.new(2026, 11, 1), to: Date.new(2026, 11, 30), planned: 500.to_d, spent: 550.to_d, closed: true}
    ]
    assert_equal [[500, 100, false], [600, 150, false], [500, -50, true]], H.rows(records).map { |r| [r[:available], r[:variance], r[:over]] }
    current = {from: Date.new(2026, 12, 1), to: Date.new(2026, 12, 31), planned: 500.to_d, spent: 300.to_d, closed: false}
    comparison = H.compare(records + [current], current)
    assert_equal 3, comparison[:periods]
    assert_equal BigDecimal("466.67"), comparison[:average_spent]
    assert_equal(-250.to_d, comparison[:change_from_previous])
    assert_equal BigDecimal("-45.45"), comparison[:change_from_previous_percent]
    assert_equal "rising", comparison[:trend]
    assert_equal "insufficient_data", H.compare(records.first(2))[:trend]
  end

  test "forecast with the spec's 75%-at-half-month example, and limitations instead of fabricated numbers" do
    f = H.forecast(window: {from: Date.new(2026, 11, 1), to: Date.new(2026, 11, 30)}, today: Date.new(2026, 11, 15), available: 400, spent: 300)
    assert f[:reliable]
    assert_equal 600.to_d, f[:projected_spent]
    assert_equal(-200.to_d, f[:projected_variance])
    assert f[:projected_over]
    assert_in_delta 1.5, f[:pace_ratio].to_f, 0.0001
    assert_equal BigDecimal("6.66"), f[:daily_allowance]
    # Multiply before dividing (PWA-003, the TypeScript twin's integer arithmetic): 0.49 x 30 / 12 = 1.225 -> 1.23, not 1.22.
    assert_equal 12, H.forecast(window: {from: Date.new(2026, 11, 1), to: Date.new(2026, 11, 30)}, today: Date.new(2026, 11, 12), available: 400, spent: BigDecimal("0.49"))[:elapsed_days]
    assert_equal BigDecimal("1.23"), H.forecast(window: {from: Date.new(2026, 11, 1), to: Date.new(2026, 11, 30)}, today: Date.new(2026, 11, 12), available: 400, spent: BigDecimal("0.49"))[:projected_spent]
    assert_equal "too_early", H.forecast(window: {from: Date.new(2026, 12, 1), to: Date.new(2026, 12, 31)}, today: Date.new(2026, 12, 2), available: 400, spent: 90)[:limitation]
    assert_equal "open_ended", H.forecast(window: {from: Date.new(2026, 12, 1), to: nil}, today: Date.new(2026, 12, 20), available: 400, spent: 90)[:limitation]
    assert_nil H.forecast(window: {from: Date.new(2026, 12, 1), to: Date.new(2026, 12, 31)}, today: Date.new(2026, 12, 20), available: 0, spent: 90)[:projected_spent]
  end

  test "current period numbers for a legacy budget come from the ledger" do
    user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    cash = user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    Finance::Transaction.create!(user: user, bank_account: cash, entry_origin: "manual", kind: "expense", amount: -60, booked_on: Date.new(2026, 12, 2),
      description: "Synthetic", original_description: "Synthetic", category: "Food & dining", category_source: "user")
    budget = user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    current = H.new(user, today: Date.new(2026, 12, 16)).current(budget)
    assert_equal Date.new(2026, 12, 1), current[:from]
    assert_equal 60.to_d, current[:spent]
    assert_equal 100.to_d, current[:available]
    assert current.dig(:forecast, :projected_over)
  end

  test "closing periods appends immutable history, chains rollover and is idempotent" do
    assert Finance::BudgetPeriod.available?, "the table is in db/schema.rb; a missing table is a broken schema load, not a skip"
    user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    cash = user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    [[Date.new(2026, 10, 5), -70], [Date.new(2026, 11, 5), -130], [Date.new(2026, 12, 2), -20]].each do |on, amount|
      Finance::Transaction.create!(user: user, bank_account: cash, entry_origin: "manual", kind: "expense", amount: amount, booked_on: on,
        description: "Synthetic", original_description: "Synthetic", category: "Food & dining", category_source: "user")
    end
    budget = user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 100, alert_percent: 90,
      period_config: {kind: "month", starts_on: "2026-10-01"}, rollover_policy: {mode: "both"})
    history = H.new(user, today: Date.new(2026, 12, 16))
    rows = history.close_due_periods(budget)
    assert_equal [[Date.new(2026, 10, 1), 0, 70, 30], [Date.new(2026, 11, 1), 30, 130, 0]], rows.map { |r| [r.starts_on, r.carried_in.to_i, r.spent.to_i, r.carry_out.to_i] }
    assert_equal [], history.close_due_periods(budget)
    assert_equal 2, Finance::BudgetPeriod.where(budget: budget).count
    assert_raises(ActiveRecord::RecordInvalid) { rows.first.update!(spent: 1) }
    current = history.current(budget)
    assert_equal 0.to_d, current[:carried_in]
    assert_equal 2, current.dig(:comparison, :periods)
  end

  test "plan timeline separates the original plan from adjustments" do
    user = create(:onboarded_user, usage_region: "US")
    budget = user.finance_budgets.create!(period: "month", amount: 100, alert_percent: 90)
    actions = Finance::BudgetActions.new(user)
    actions.update(budget.id, amount: "150")
    actions.update(budget.id, amount: "175")
    timeline = H.new(user).plan_timeline(budget.reload)
    assert_equal "100.0", timeline[:original]["amount"]
    assert_equal %w[150.0 175.0], timeline[:adjustments].map { |a| a[:after]["amount"] }
    assert_equal [false, false], timeline[:adjustments].map { |a| a[:automated] }
  end
end
