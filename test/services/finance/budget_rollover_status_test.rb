require "test_helper"

# PWA-048 / A04c-03 and PWA-049 / A04c-04: one definition of a period's available amount (plan + the carry from
# the adjacent closed period) for Budget#status_on, Budget#method_status, Finance::BudgetHistory#current and the
# notifications; and an envelope rollover that counts only in the period it was carried into.
class Finance::BudgetRolloverStatusTest < ActiveSupport::TestCase
  include ActiveSupport::Testing::TimeHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    @cash = @user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    @tree = Finance::CategoryTree.new(@user)
    @month_start = Finance::Book.default_for(@user).month_start_day
  end

  teardown { travel_back }

  def spend(on, amount, category = "Food & dining")
    Finance::Transaction.create!(user: @user, bank_account: @cash, entry_origin: "manual", kind: "expense", amount: -amount.to_d, booked_on: on,
      description: "Synthetic", original_description: "Synthetic", category: category, category_source: "user")
  end

  test "status_on and method_status include the rollover carry that BudgetHistory#current and notifications use" do
    travel_to Time.utc(2026, 12, 16, 12)
    spend(Date.new(2026, 12, 3), 150)
    budget = @user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 100, alert_percent: 90,
      period_config: {kind: "month", starts_on: "2026-11-01"}, rollover_policy: {mode: "surplus"})
    history = Finance::BudgetHistory.new(@user, today: Date.new(2026, 12, 16), policy: Finance::BudgetClosePolicy.build("restatement", 0))
    closed = history.close_due_periods(budget)
    assert_equal [[Date.new(2026, 11, 1), 100.to_d]], closed.map { |row| [row.starts_on, row.carry_out.to_d] }, "November was unspent: 100 carries out"

    current = history.current(budget)
    assert_equal 200.to_d, current[:available]

    status = budget.status_on(Date.new(2026, 12, 16), month_start: @month_start, tree: @tree)
    assert_equal current[:available], status[:limit], "the page/JSON/Billie limit is the same available amount alerts use"
    assert_equal 50.to_d, status[:remaining]
    assert_equal "ok", status[:level], "150 of 200 is not over budget"
    assert_equal 100.to_d, status[:carried_in]
    assert_equal 100.to_d, status[:planned]

    method = budget.method_status(Date.new(2026, 12, 16), month_start: @month_start, tree: @tree)
    assert_equal 200.to_d, method[:limit]
    assert_equal 50.to_d, method[:remaining]
    assert_not_equal "overspent", method[:level]

    november = budget.status_on(Date.new(2026, 11, 15), month_start: @month_start, tree: @tree)
    assert_equal 100.to_d, november[:limit], "the first period received no carry"
    assert_nil november[:carried_in]
  end

  test "a budget without rollover keeps its planned limit" do
    travel_to Time.utc(2026, 12, 16, 12)
    spend(Date.new(2026, 12, 3), 150)
    budget = @user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 100, alert_percent: 90,
      period_config: {kind: "month", starts_on: "2026-11-01"})
    Finance::BudgetHistory.new(@user, today: Date.new(2026, 12, 16)).close_due_periods(budget)
    status = budget.status_on(Date.new(2026, 12, 16), month_start: @month_start, tree: @tree)
    assert_equal 100.to_d, status[:limit]
    assert_equal "over", status[:level]
    assert_not status.key?(:carried_in)
  end

  test "an envelope rollover counts only in the period it was carried into" do
    actions = Finance::BudgetActions.new(@user)
    travel_to Time.utc(2027, 1, 15, 12)
    budget = actions.create(scope: "", period: "month", amount: "100", planning_method: "envelope").budget
    assert actions.allocate(budget.id, label: "Food", amount: "60", category: "Food & dining").ok
    assert actions.allocate(budget.id, label: "Fun", amount: "40", category: "Entertainment").ok
    assert actions.set_envelope_rollover(budget.id, label: "Fun", amount: "50").ok
    fun =->(status) { status[:envelopes].find { |envelope| envelope[:label] == "Fun" } }
    assert_equal 90.to_d, fun.call(actions.dashboard(budget.id))[:available], "January: 40 allocated + 50 carried in"

    travel_to Time.utc(2027, 2, 15, 12)
    february = fun.call(actions.dashboard(budget.id))
    assert_equal 0.to_d, february[:rollover], "January's rollover does not repeat in February"
    assert_equal 40.to_d, february[:available]
    assert_equal 90.to_d, fun.call(actions.dashboard(budget.id, on: Date.new(2027, 1, 20)))[:available], "January still shows its own rollover"
    assert_equal({"Fun" => "2027-01-01"}, budget.reload.method_inputs["envelope_rollover_periods"])

    assert actions.set_envelope_rollover(budget.id, label: "Food", amount: "5").ok
    inputs = budget.reload.method_inputs
    assert_equal({"Food" => "5.0"}, inputs["envelope_rollover"], "writing in February drops January's spent rollover")
    assert_equal({"Food" => "2027-02-01"}, inputs["envelope_rollover_periods"])
  end

  test "a legacy unstamped envelope rollover is limited to the period in which it was set" do
    actions = Finance::BudgetActions.new(@user)
    travel_to Time.utc(2027, 1, 15, 12)
    budget = actions.create(scope: "", period: "month", amount: "100", planning_method: "envelope").budget
    assert actions.allocate(budget.id, label: "Fun", amount: "40", category: "Entertainment").ok
    budget.reload.update!(method_inputs: budget.method_inputs.merge("envelope_rollover" => {"Fun" => "50.0"}))
    fun = ->(status) { status[:envelopes].find { |envelope| envelope[:label] == "Fun" } }
    assert_equal 90.to_d, fun.call(actions.dashboard(budget.id))[:available]

    travel_to Time.utc(2027, 3, 10, 12)
    assert_equal 40.to_d, fun.call(actions.dashboard(budget.id))[:available], "the legacy value is not applied forever"
    assert_equal 90.to_d, fun.call(actions.dashboard(budget.id, on: Date.new(2027, 1, 31)))[:available]
  end
end
