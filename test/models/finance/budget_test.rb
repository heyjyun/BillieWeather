require "test_helper"

# Finance::Budget: validations (one scope, same owner, amount/alert bounds), scope_label, and
# status_on (period bounds, category subtree, project scope, refunds net out, alert levels).
class Finance::BudgetTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @account = Finance::BankAccount.create!(user: @user, identity_key: "c" * 64, bank_name: "Synthetic Bank", name: "Checking", currency: "USD", last4: "1234", kind: "cash")
    @tree = Finance::CategoryTree.new(@user)
  end

  def entry(category: Finance::Category::UNCATEGORIZED, project: nil, amount: "-10.00", kind: nil, booked_on: Date.new(2026, 10, 5))
    Finance::Transaction.create!(user: @user, bank_account: @account, entry_origin: "manual", kind: kind || (amount.to_d.negative? ? "expense" : "income"),
      amount: amount, booked_on: booked_on, description: "Synthetic", category: category, project: project, category_source: "user")
  end

  test "a budget needs exactly one scope: everything, a category, or a project" do
    budget = Finance::Budget.new(user: @user, period: "month", amount: 100, alert_percent: 90, category: "Food & dining", project: Finance::Project.create!(user: @user, name: "Trip"))
    assert budget.invalid?
    assert budget.errors.added?(:base, :one_scope)
  end

  test "a project from another user can't scope a budget" do
    other = create(:onboarded_user, usage_region: "US")
    their_project = Finance::Project.create!(user: other, name: "Not yours")
    budget = Finance::Budget.new(user: @user, period: "month", amount: 100, alert_percent: 90, project: their_project)
    assert budget.invalid?
    assert budget.errors.added?(:project, :same_owner)
  end

  test "amount must be positive and under the ceiling; alert_percent must be an integer in 1..100" do
    assert Finance::Budget.new(user: @user, period: "month", amount: 0, alert_percent: 90).invalid?
    assert Finance::Budget.new(user: @user, period: "month", amount: -5, alert_percent: 90).invalid?
    assert Finance::Budget.new(user: @user, period: "month", amount: 10**13, alert_percent: 90).invalid?
    assert Finance::Budget.new(user: @user, period: "month", amount: 100, alert_percent: 0).invalid?
    assert Finance::Budget.new(user: @user, period: "month", amount: 100, alert_percent: 101).invalid?
    assert Finance::Budget.new(user: @user, period: "month", amount: 100, alert_percent: 50.5).invalid?
    assert Finance::Budget.new(user: @user, period: "month", amount: 100, alert_percent: 90).valid?
  end

  test "period must be one of the known budget periods" do
    assert Finance::Budget.new(user: @user, period: "fortnight", amount: 100, alert_percent: 90).invalid?
    assert Finance::Budget.new(user: @user, period: "month", amount: 100, alert_percent: 90).valid?
    assert Finance::Budget.new(user: @user, period: "year", amount: 100, alert_percent: 90).valid?
  end

  test "scope_label is the project name, the category, or nothing for an everything budget" do
    project = Finance::Project.create!(user: @user, name: "Japan trip")
    assert_equal "Japan trip", Finance::Budget.new(project: project).scope_label
    assert_equal "Food & dining", Finance::Budget.new(category: "Food & dining").scope_label
    assert_nil Finance::Budget.new.scope_label
  end

  test "status_on sums only the category's subtree, net of refunds, within the budget's period" do
    entry(category: "Food & dining", amount: "-60.00")
    entry(category: "Groceries", amount: "-20.00") # a Food & dining subcategory
    entry(category: "Food & dining", amount: "30.00", kind: "refund")
    entry(category: "Housing", amount: "-500.00") # a different top-level category: excluded
    entry(category: "Food & dining", amount: "-1000.00", booked_on: Date.new(2026, 9, 5)) # outside the period: excluded

    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    status = budget.status_on(Date.new(2026, 10, 15), month_start: 1, tree: @tree)
    assert_equal 50, status[:spent]
    assert_equal 100, status[:limit]
    assert_equal 50, status[:remaining]
    assert_equal "ok", status[:level]
    assert_equal Date.new(2026, 10, 1), status[:from]
    assert_equal Date.new(2026, 10, 31), status[:to]
  end

  test "status_on for a project sums only that project's entries" do
    trip = Finance::Project.create!(user: @user, name: "Japan trip")
    other_trip = Finance::Project.create!(user: @user, name: "Other trip")
    entry(project: trip, amount: "-200.00")
    entry(project: other_trip, amount: "-200.00")
    entry(amount: "-50.00") # no project: excluded

    budget = Finance::Budget.create!(user: @user, period: "month", project: trip, amount: 1000, alert_percent: 90)
    status = budget.status_on(Date.new(2026, 10, 15), month_start: 1, tree: @tree)
    assert_equal 200, status[:spent]
  end

  test "status_on with neither category nor project counts all expense spending" do
    entry(category: "Food & dining", amount: "-60.00")
    entry(category: "Housing", amount: "-40.00")
    budget = Finance::Budget.create!(user: @user, period: "month", amount: 1000, alert_percent: 90)
    status = budget.status_on(Date.new(2026, 10, 15), month_start: 1, tree: @tree)
    assert_equal 100, status[:spent]
  end

  test "status_on reaches warning at the alert threshold and over past the limit" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    entry(category: "Food & dining", amount: "-90.00")
    assert_equal "warning", budget.status_on(Date.new(2026, 10, 15), month_start: 1, tree: @tree)[:level]
    entry(category: "Food & dining", amount: "-15.00")
    assert_equal "over", budget.status_on(Date.new(2026, 10, 15), month_start: 1, tree: @tree)[:level]
  end

  test "status_on respects a non-default month start day" do
    # month_start: 20 means each cycle runs the 20th through the 19th of the next month.
    entry(category: "Food & dining", amount: "-40.00", booked_on: Date.new(2026, 10, 10)) # in the Sep 20 - Oct 19 cycle
    entry(category: "Food & dining", amount: "-40.00", booked_on: Date.new(2026, 10, 25)) # in the Oct 20 - Nov 19 cycle
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 1000, alert_percent: 90)
    sep_cycle = budget.status_on(Date.new(2026, 10, 15), month_start: 20, tree: @tree)
    assert_equal 40, sep_cycle[:spent]
    assert_equal [Date.new(2026, 9, 20), Date.new(2026, 10, 19)], [sep_cycle[:from], sep_cycle[:to]]
    oct_cycle = budget.status_on(Date.new(2026, 10, 26), month_start: 20, tree: @tree)
    assert_equal 40, oct_cycle[:spent]
    assert_equal [Date.new(2026, 10, 20), Date.new(2026, 11, 19)], [oct_cycle[:from], oct_cycle[:to]]
  end

  test "an existing spending-limit budget is monitored as a Simple Spending Limit with its own pace forecast" do
    entry(category: "Food & dining", amount: "-55.00")
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    assert_equal "simple", budget.planning_method
    status = budget.method_status(Date.new(2026, 10, 15), month_start: 1, tree: @tree)
    assert_equal "simple", status[:method]
    assert_equal 55.to_d, status[:actual]
    assert_equal({elapsed_days: 15, total_days: 31}, status[:progress])
    assert_equal BigDecimal("113.67"), status[:forecast][:forecast], "55 over 15 of 31 days, to the cent"
    assert_equal "forecast_overspend", status[:level]
  end

  test "the planning currency defaults to the reporting currency and must be a known code" do
    assert_equal (@user.finance_profile&.currency || "USD"), Finance::Budget.new(user: @user).planning_currency
    assert Finance::Budget.new(user: @user, period: "month", amount: 1, alert_percent: 90, currency: "ZZZ").invalid?
    assert Finance::Budget.new(user: @user, period: "month", amount: 1, alert_percent: 90, currency: "JPY").valid?
    assert_equal 1.to_d, Finance::Budget.new(user: @user, currency: "JPY").unit_amount
  end
end
