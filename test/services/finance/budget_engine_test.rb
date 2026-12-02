require "test_helper"

# Ruby port of packages/finance-core/src/budget/engine.ts (docs/architecture/budget-engine.md §4/§6).
# Same cases as packages/finance-core/test/budget.test.ts, translated from integer minor units to
# BigDecimal dollars (this module's convention, matching Finance::Budget#amount).
class Finance::BudgetEngineTest < ActiveSupport::TestCase
  def d(value)
    BigDecimal(value.to_s)
  end

  test "allocation_status / category_budget_summary (6.1): flags ok/warning/over and totals correctly" do
    allocations = [
      {label: "Rent", planned: d(1800), actual: d(1850)},
      {label: "Dining", planned: d(500), actual: d(460)},
      {label: "Shopping", planned: d(300), actual: d(350)},
    ]
    summary = Finance::BudgetEngine.category_budget_summary(allocations)
    assert_equal %w[over warning over], summary[:allocations].map { |a| a[:status] }
    assert_equal d(2600), summary[:total_planned]
    assert_equal d(2660), summary[:total_actual]
    assert_equal d(-60), summary[:total_remaining]
  end

  test "allocation_status (6.1): a zero-planned allocation with no spend is ok, not NaN" do
    status = Finance::BudgetEngine.allocation_status(label: "Misc", planned: d(0), actual: d(0))
    assert_equal "ok", status[:status]
    assert_equal d(0), status[:remaining]
  end

  test "envelope_status (6.2): includes rollover in availability and flags overspend" do
    status = Finance::BudgetEngine.envelope_status(label: "Groceries", allocated: d(400), spent: d(450), rollover: d(20))
    assert_equal d(420), status[:available]
    assert_equal d(-30), status[:remaining]
    assert status[:overspent]
  end

  test "reallocate_envelopes (6.2): moves allocated amounts between envelopes without touching spend" do
    envelopes = [
      {label: "Shopping", allocated: d(300), spent: d(100)},
      {label: "Groceries", allocated: d(400), spent: d(400)},
    ]
    shopping, groceries = Finance::BudgetEngine.reallocate_envelopes(envelopes, from_label: "Shopping", to_label: "Groceries", amount: d(100))
    assert_equal d(200), shopping[:allocated]
    assert_equal d(500), groceries[:allocated]
    assert_equal d(400), groceries[:spent]
  end

  test "percentage_plan (6.3): resolves amounts from a funding base and reports the unallocated remainder" do
    plan = Finance::BudgetEngine.percentage_plan(d(5000), [
      {label: "Needs", percent: d(50)},
      {label: "Wants", percent: d(30)},
      {label: "Savings", percent: d(15)},
    ])
    assert_equal d(95), plan[:allocated_percent]
    assert_equal d(5), plan[:unallocated_percent]
    assert_equal d(250), plan[:unallocated]
    assert plan[:valid]
    assert_equal d(2500), plan[:allocations].find { |a| a[:label] == "Needs" }[:planned]
  end

  test "percentage_plan (6.3): is invalid when allocations exceed 100%, and never silently clamps" do
    plan = Finance::BudgetEngine.percentage_plan(d(1000), [{label: "A", percent: d(60)}, {label: "B", percent: d(60)}])
    assert_not plan[:valid]
    assert_equal d(120), plan[:allocated_percent]
  end

  test "zero_based_summary (6.4): treats savings and debt as valid allocations, not leftover spending money" do
    summary = Finance::BudgetEngine.zero_based_summary(d(5000), [
      {label: "Rent", amount: d(1800), kind: "spending"},
      {label: "Savings", amount: d(1000), kind: "savings"},
      {label: "Credit card", amount: d(500), kind: "debt"},
    ])
    assert_equal d(3300), summary[:allocated]
    assert_equal d(1700), summary[:unallocated]
    assert_equal({"spending" => d(1800), "savings" => d(1000), "debt" => d(500)}, summary[:by_kind])
    assert_not summary[:fully_allocated]
  end

  test "goal_status (6.5): computes the required periodic contribution only when a target date is given" do
    with_date = Finance::BudgetEngine.goal_status(target: d(1200), current: d(300), as_of: Date.new(2026, 12, 2), target_date: Date.new(2027, 3, 2))
    assert_equal d(900), with_date[:remaining]
    assert with_date[:periods_remaining] > 0
    assert with_date[:required_contribution] > 0

    no_date = Finance::BudgetEngine.goal_status(target: d(1200), current: d(300), as_of: Date.new(2026, 12, 2))
    assert_nil no_date[:periods_remaining]
    assert_nil no_date[:required_contribution]
  end

  test "goal_status (6.5): is achieved once current reaches target, with progress capped at 1" do
    status = Finance::BudgetEngine.goal_status(target: d(1000), current: d(1500), as_of: Date.new(2026, 12, 2))
    assert status[:achieved]
    assert_equal d(1), status[:progress_ratio]
    assert_equal d(0), status[:remaining]
  end

  test "estimated_completion_date (6.5): returns nil rather than a fabricated date at zero pace" do
    assert_nil Finance::BudgetEngine.estimated_completion_date(d(500), d(0), 30, Date.new(2026, 12, 2))
    assert_equal Date.new(2026, 12, 2), Finance::BudgetEngine.estimated_completion_date(d(0), d(0), 30, Date.new(2026, 12, 2))
    assert_equal Date.new(2027, 3, 2), Finance::BudgetEngine.estimated_completion_date(d(600), d(200), 30, Date.new(2026, 12, 2))
  end

  test "revenue_expense_summary (6.7): keeps capex, financing, tax reserve and owner distributions out of operating expenses" do
    summary = Finance::BudgetEngine.revenue_expense_summary(
      expected_revenue: d(10000),
      cost_of_goods: d(2000),
      fixed_operating_expenses: d(1500),
      variable_operating_expenses: d(1000),
      tax_reserve: d(800),
      capital_expenditures: d(500),
      financing_obligations: d(200),
      owner_distributions: d(300)
    )
    assert_equal d(8000), summary[:gross_profit]
    assert_equal d(2500), summary[:operating_expenses]
    assert_equal d(5500), summary[:operating_profit]
    assert_equal d(55), summary[:operating_margin_percent]
    assert_equal d(1800), summary[:non_operating_outflows]
    assert_equal d(3700), summary[:net_cash_impact]
  end

  test "revenue_expense_summary (6.7): reports a nil margin, not a divide-by-zero artifact, when revenue is 0" do
    summary = Finance::BudgetEngine.revenue_expense_summary(expected_revenue: d(0), cost_of_goods: d(0), fixed_operating_expenses: d(10), variable_operating_expenses: d(0))
    assert_nil summary[:operating_margin_percent]
  end

  test "variance_analysis: forecasts end-of-period spend from pace, and flags unreliable forecasts at 0% elapsed" do
    mid_period = Finance::BudgetEngine.variance_analysis(planned: d(1000), actual: d(600), period_elapsed_ratio: d("0.5"))
    assert_equal d(1200), mid_period[:forecast_end_of_period]
    assert_equal d(200), mid_period[:forecast_variance]
    assert mid_period[:forecast_reliable]

    start = Finance::BudgetEngine.variance_analysis(planned: d(1000), actual: d(0), period_elapsed_ratio: d(0))
    assert_not start[:forecast_reliable]
  end
end
