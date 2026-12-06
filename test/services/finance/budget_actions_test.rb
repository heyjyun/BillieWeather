require "test_helper"

# Finance::BudgetActions: the structured create/update/delete/query surface behind
# Finance::BudgetsController and (per the integration contract documented at the bottom of
# app/services/finance/budget_actions.rb) the future Billie Command budget handlers. The controller's
# own integration test (test/integration/finance_budgets_controller_test.rb) covers the HTTP layer on
# top of this; these tests exercise the service directly.
class Finance::BudgetActionsTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @other = create(:onboarded_user, usage_region: "US")
    @actions = Finance::BudgetActions.new(@user)
  end

  test "create resolves a category scope" do
    result = @actions.create(scope: "category:Food & dining", period: "month", amount: "100.00", alert_percent: "80")
    assert result.ok
    assert_equal "Food & dining", result.budget.category
    assert_nil result.budget.project_id
    assert_equal 80, result.budget.alert_percent
  end

  test "create resolves a project scope owned by the user" do
    trip = Finance::Project.create!(user: @user, name: "Japan trip")
    result = @actions.create(scope: "project:#{trip.id}", period: "year", amount: "4000")
    assert result.ok
    assert_equal trip.id, result.budget.project_id
    assert_equal 90, result.budget.alert_percent, "column default when not given"
  end

  test "W12: create resolves a tag scope owned by the user, tracked through a compound scope, not the legacy category/project" do
    tag = Finance::Tag.create!(user: @user, name: "Business trip")
    spend("Food & dining", "-20")
    tagged = spend("Travel", "-75")
    Finance::TransactionTag.create!(finance_transaction: tagged, tag: tag)
    result = @actions.create(scope: "tag:#{tag.id}", period: "month", amount: "100")
    assert result.ok, result.errors.inspect
    budget = result.budget
    assert_nil budget.category
    assert_nil budget.project_id
    assert budget.compound_scope?
    assert_equal [tag.id], budget.scope_document.dig("include", "tags")
    status = budget.status_on(@user.finance_today, month_start: Finance::Book.default_for(@user).month_start_day, tree: Finance::CategoryTree.new(@user))
    assert_equal 75.to_d, status[:spent], "only the tagged entry counts, not the other category's spending"
  end

  test "W12: create resolves an account scope owned by the user" do
    other_account = Finance::BankAccount.create!(user: @user, identity_key: "e" * 64, bank_name: "Other Bank", name: "Card", currency: "USD", last4: "9999", kind: "credit")
    spend("Food & dining", "-20", account: other_account)
    spend("Travel", "-75")
    account = @cash
    result = @actions.create(scope: "account:#{account.id}", period: "month", amount: "100")
    assert result.ok, result.errors.inspect
    budget = result.budget
    assert_equal [account.id], budget.scope_document.dig("include", "accounts")
    status = budget.status_on(@user.finance_today, month_start: Finance::Book.default_for(@user).month_start_day, tree: Finance::CategoryTree.new(@user))
    assert_equal 75.to_d, status[:spent], "only the matching account's entry counts"
  end

  test "W12: create raises RecordNotFound for a tag or account outside the user" do
    their_tag = Finance::Tag.create!(user: @other, name: "Not yours")
    assert_raises(ActiveRecord::RecordNotFound) { @actions.create(scope: "tag:#{their_tag.id}", period: "month", amount: "100") }
    their_account = Finance::BankAccount.create!(user: @other, identity_key: "f" * 64, bank_name: "Other", name: "Not yours", currency: "USD", last4: "0001", kind: "cash")
    assert_raises(ActiveRecord::RecordNotFound) { @actions.create(scope: "account:#{their_account.id}", period: "month", amount: "100") }
  end

  test "create raises RecordNotFound for a project outside the user, not a validation error" do
    their_trip = Finance::Project.create!(user: @other, name: "Not yours")
    assert_raises(ActiveRecord::RecordNotFound) { @actions.create(scope: "project:#{their_trip.id}", period: "month", amount: "100") }
  end

  test "create with an empty scope makes an everything budget, and strips thousands separators" do
    result = @actions.create(scope: "", period: "month", amount: "1,000.00", alert_percent: "90")
    assert result.ok
    assert_nil result.budget.category
    assert_nil result.budget.project_id
    assert_equal 1000.0, result.budget.amount.to_f
  end

  test "create reports validation errors without raising, and saves nothing" do
    result = @actions.create(scope: "", period: "month", amount: "-5", alert_percent: "90")
    assert_not result.ok
    assert result.errors.present?
    assert_equal 0, @user.finance_budgets.count
  end

  test "update changes amount, alert_percent and period, leaving the scope untouched" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    result = @actions.update(budget.id, period: "year", amount: "250", alert_percent: "75")
    assert result.ok
    budget.reload
    assert_equal "Food & dining", budget.category
    assert_equal "year", budget.period
    assert_equal 250.0, budget.amount.to_f
    assert_equal 75, budget.alert_percent
  end

  test "update rejects an invalid change and keeps the original values" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    result = @actions.update(budget.id, amount: "0", alert_percent: "90")
    assert_not result.ok
    assert_equal 100.0, budget.reload.amount.to_f
  end

  test "update raises RecordNotFound for another user's budget" do
    theirs = Finance::Budget.create!(user: @other, period: "month", amount: 100, alert_percent: 90)
    assert_raises(ActiveRecord::RecordNotFound) { @actions.update(theirs.id, amount: "50", alert_percent: "90") }
    assert_equal 100.0, theirs.reload.amount.to_f
  end

  test "delete removes the budget and raises RecordNotFound for another user's" do
    theirs = Finance::Budget.create!(user: @other, period: "month", amount: 100, alert_percent: 90)
    assert_raises(ActiveRecord::RecordNotFound) { @actions.delete(theirs.id) }
    assert Finance::Budget.exists?(theirs.id)

    mine = Finance::Budget.create!(user: @user, period: "month", amount: 100, alert_percent: 90)
    result = @actions.delete(mine.id)
    assert result.ok
    assert_not Finance::Budget.exists?(mine.id)
  end

  test "create, update and delete each write an audit event with only the changed fields" do
    created = @actions.create(scope: "category:Food & dining", period: "month", amount: "100", alert_percent: "90").budget
    create_event = Finance::AuditEvent.where(user: @user, subject_type: "Budget", subject_id: created.id.to_s, action: "create").sole
    assert_equal "Food & dining", create_event.summary

    @actions.update(created.id, amount: "150", alert_percent: "90")
    update_event = Finance::AuditEvent.where(user: @user, subject_type: "Budget", subject_id: created.id.to_s, action: "update").sole
    assert_equal({"amount" => "100.0"}, update_event.changes_data["before"])
    assert_equal({"amount" => "150.0"}, update_event.changes_data["after"])

    @actions.delete(created.id)
    assert Finance::AuditEvent.where(user: @user, subject_type: "Budget", subject_id: created.id.to_s, action: "delete").exists?
  end

  test "query returns each budget's status as of a given day, optionally filtered by category" do
    cash = Finance::BankAccount.create!(user: @user, identity_key: "c" * 64, bank_name: "Synthetic Bank", name: "Wallet", currency: "USD", last4: "1234", kind: "cash")
    Finance::Transaction.create!(user: @user, bank_account: cash, entry_origin: "manual", kind: "expense", amount: "-95.00", booked_on: @user.finance_today,
      description: "Synthetic", category: "Food & dining", category_source: "user")
    food = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    Finance::Budget.create!(user: @user, period: "month", category: "Housing", amount: 500, alert_percent: 90)

    all = @actions.query(on: @user.finance_today)
    assert_equal 2, all.size

    filtered = @actions.query(on: @user.finance_today, category: "Food & dining")
    assert_equal [food.id], filtered.map { |row| row[:budget].id }
    assert_equal "warning", filtered.first[:status][:level]
  end

  # --- method-specific persistence and validation (spec §6) ------------------------------------------

  def spend(category, amount, on: @user.finance_today, account: nil)
    @cash ||= Finance::BankAccount.create!(user: @user, identity_key: "d" * 64, bank_name: "Synthetic Bank", name: "Wallet", currency: "USD", last4: "4321", kind: "cash")
    Finance::Transaction.create!(user: @user, bank_account: account || @cash, entry_origin: "manual", kind: amount.to_d.negative? ? "expense" : "income",
      amount: amount, booked_on: on, description: "Synthetic", category: category, category_source: "user")
  end

  def errors_of(result) = result.errors.join(" ")

  test "category lines link to category subtrees and refuse parent/child overlap and over-allocation" do
    budget = @actions.create(scope: "", period: "month", amount: "500", planning_method: "category").budget
    assert @actions.allocate(budget.id, label: "Food & dining", amount: "300").ok
    assert_equal "Food & dining", budget.allocations.sole.category, "a label naming a category links that category"
    overlap = @actions.allocate(budget.id, label: "Groceries", amount: "100")
    assert_not overlap.ok
    assert_match I18n.t("budget_planning.issues.overlapping_categories"), errors_of(overlap)
    assert_not @actions.allocate(budget.id, label: "Housing", amount: "250").ok, "300 + 250 exceeds the 500 budget"
    assert @actions.allocate(budget.id, label: "Home", amount: "200", category: "Housing").ok
    assert_not @actions.allocate(budget.id, label: "Nope", amount: "1", category: "No such category").ok
    spend("Groceries", "-40.00")
    spend("Housing", "-210.00")
    spend("Uncategorized", "-5.00")
    status = @actions.dashboard(budget.id)
    assert_equal "category", status[:method]
    assert_equal [40.to_d, 210.to_d], status[:lines].map { |line| line[:actual] }
    assert_equal "overspent", status[:lines].last[:level]
    assert_equal 5.to_d, status[:unplanned_actual]
    assert_equal 0.to_d, status[:unallocated]
  end

  test "W7: a period override changes only that period's planned amount, not the recurring plan; it clears, and a closed period cannot be overridden" do
    travel_to Time.utc(2026, 12, 20, 12) do
      budget = @actions.create(scope: "", period: "month", amount: "100", alert_percent: 90, status: "active").budget
      history = Finance::BudgetHistory.new(@user, today: Date.new(2026, 12, 20))
      current_start = history.current(budget)[:from]
      assert_equal Date.new(2026, 12, 1), current_start

      result = @actions.set_period_override(budget.id, starts_on: current_start, amount: "250")
      assert result.ok, result.errors.inspect
      assert_equal 100.to_d, budget.reload.amount, "the recurring plan is untouched"
      assert_equal 250.to_d, history.current(budget)[:planned]
      month_start = Finance::Book.default_for(@user).month_start_day
      assert_equal 250.to_d, budget.reload.method_status(Date.new(2026, 12, 20), month_start: month_start, tree: Finance::CategoryTree.new(@user))[:limit]
      assert_equal 250.to_d, budget.status_on(Date.new(2026, 12, 20), month_start: month_start, tree: Finance::CategoryTree.new(@user))[:limit]

      assert @actions.set_period_override(budget.id, starts_on: current_start, amount: "").ok
      assert_equal 100.to_d, history.current(budget.reload)[:planned], "clearing restores the recurring plan"

      assert_not @actions.set_period_override(budget.id, starts_on: current_start - 60, amount: "250").ok, "a date outside the current period is refused"

      draft = @actions.create(scope: "category:Housing", period: "month", amount: "50", alert_percent: 90, status: "draft").budget
      assert_not @actions.set_period_override(draft.id, starts_on: current_start, amount: "250").ok, "a draft budget has no tracked period to override"
    end
  end

  test "W5: the display view is a pure preference -- persisted, validated, and never a plan revision" do
    budget = @actions.create(scope: "", period: "month", amount: "100", alert_percent: 90).budget
    assert_equal 0, budget.revisions.count

    result = @actions.set_view(budget.id, view: "bar")
    assert result.ok, result.errors.inspect
    assert_equal "bar", budget.reload.view_preference
    assert_equal 0, budget.revisions.count, "switching views must not write a plan revision"
    assert_equal 100.to_d, budget.amount, "switching views must not change the plan"

    assert_not @actions.set_view(budget.id, view: "astrology").ok, "not one of Domain::BUDGET_VIEWS"
    assert_equal "bar", budget.reload.view_preference, "the refused write left the prior preference untouched"
  end

  test "envelopes: funding cannot be over-assigned, spent money cannot be moved, rollover counts as available" do
    budget = @actions.create(scope: "", period: "month", amount: "100", planning_method: "envelope").budget
    assert @actions.allocate(budget.id, label: "Food", amount: "60", category: "Food & dining").ok
    assert @actions.allocate(budget.id, label: "Fun", amount: "40", category: "Entertainment").ok
    assert_not @actions.allocate(budget.id, label: "Extra", amount: "1").ok, "all funding is already assigned"
    spend("Food & dining", "-50.00")
    refused = @actions.transfer(budget.id, from_label: "Food", to_label: "Fun", amount: "20")
    assert_not refused.ok
    assert_match I18n.t("budget_planning.issues.insufficient_envelope_balance"), errors_of(refused)
    assert @actions.transfer(budget.id, from_label: "Food", to_label: "Fun", amount: "10").ok
    assert_equal({"Food" => 50.to_d, "Fun" => 50.to_d}, budget.allocations.pluck(:label, :planned_amount).to_h)
    assert_equal 0, Finance::Transaction.where(user: @user, kind: "transfer").count, "reallocation creates no transaction"
    assert @actions.set_envelope_rollover(budget.id, label: "Fun", amount: "-7.50").ok
    status = @actions.dashboard(budget.id)
    fun = status[:envelopes].find { |envelope| envelope[:label] == "Fun" }
    assert_equal BigDecimal("42.5"), fun[:available]
    assert_equal 0.to_d, status[:unassigned]
  end

  test "percentage shares: groups, 50/30/20 preset, income basis and over-100 refusal" do
    budget = @actions.create(scope: "", period: "month", amount: "1000.01", planning_method: "percentage").budget
    assert_not @actions.allocate(budget.id, label: "Rent", amount: "10").ok, "percentage lines are derived, not free allocations"
    assert @actions.apply_percentage_preset(budget.id, labels: {"needs" => "Necesidades"}).ok
    plan = budget.reload.percentage_plan
    assert_equal %w[Necesidades Wants Savings], plan[:lines].map { |line| line[:label] }
    assert_equal BigDecimal("1000.01"), plan[:lines].sum { |line| line[:planned] }, "largest remainder keeps the total exact"
    assert_not @actions.percentage(budget.id, label: "Debt", percent: "1").ok, "would exceed 100%"
    assert @actions.percentage(budget.id, label: "Wants", percent: "20", group: "wants", category: "Entertainment").ok
    assert @actions.percentage(budget.id, label: "Debt", percent: "10", group: "debt").ok
    assert_equal({"group" => "debt", "position" => 3}, budget.reload.method_inputs.dig("percentage_meta", "Debt"))
    assert @actions.set_funding_basis(budget.id, basis: "income").ok
    assert_nil @actions.dashboard(budget.id)[:basis], "no income recorded yet: the base is unavailable, never invented"
    spend("Salary", "2000.00")
    spend("Entertainment", "-150.00")
    status = @actions.dashboard(budget.id)
    assert_equal 2000.to_d, status[:basis]
    wants = status[:lines].find { |line| line[:label] == "Wants" }
    assert_equal 400.to_d, wants[:planned]
    assert_equal 750, wants[:actual_basis_points], "actual spending share is reported separately from the planned share"
  end

  test "zero-based plans start as drafts and activate only when every unit is assigned" do
    budget = @actions.create(scope: "", period: "month", amount: "300", planning_method: "zero_based").budget
    assert_equal "draft", budget.status
    assert @actions.allocate(budget.id, label: "Rent", amount: "200").ok
    assert @actions.allocate(budget.id, label: "Emergency fund", amount: "90", kind: "savings").ok
    refused = @actions.transition_status(budget.id, status: "active")
    assert_not refused.ok
    assert_match I18n.t("budget_planning.issues.not_balanced"), errors_of(refused)
    assert_not @actions.allocate(budget.id, label: "Card", amount: "20", kind: "debt").ok, "over-allocation"
    assert_not @actions.allocate(budget.id, label: "Card", amount: "10", kind: "fun").ok
    assert @actions.allocate(budget.id, label: "Card", amount: "10", kind: "debt").ok
    assert @actions.transition_status(budget.id, status: "active").ok
    status = @actions.dashboard(budget.id)
    assert status[:balanced]
    assert_equal({"spending" => 200.to_d, "savings" => 90.to_d, "debt" => 10.to_d, "reserve" => 0.to_d}, status[:by_kind])
  end

  test "goal: dated contributions, planned contribution and estimated completion persist" do
    budget = @actions.create(scope: "", period: "month", amount: "100", planning_method: "goal").budget
    assert_not @actions.record_contribution(budget.id, amount: "10").ok, "no goal yet"
    assert @actions.set_goal(budget.id, target_amount: "1200", target_date: "2027-06-02", frequency: "monthly", planned_contribution: "150").ok
    assert @actions.goal_contribution(budget.id, amount: "100").ok
    assert @actions.record_contribution(budget.id, amount: "50", on: "2026-11-15").ok
    assert @actions.record_contribution(budget.id, amount: "50", on: "2027-01-15").ok
    assert_not @actions.set_goal(budget.id, target_amount: "1200", frequency: "daily").ok
    status = budget.reload.method_status(Date.new(2026, 12, 2), month_start: 1, tree: Finance::CategoryTree.new(@user))
    assert_equal 150.to_d, status[:current]
    assert_equal 50.to_d, status[:scheduled]
    assert_equal 175.to_d, status[:required_contribution]
    assert_equal Date.new(2027, 7, 2), status[:estimated_completion_date]
    assert_equal "funding_shortfall", status[:level]
    assert @actions.set_goal(budget.id, target_amount: "1200", target_date: "2027-06-02", frequency: "biweekly").ok
    assert_equal "150.0", budget.reload.method_inputs["planned_contribution"], "omitting planned_contribution keeps it"
  end

  test "revenue & expense compares recorded revenue and operating spending with the plan" do
    budget = @actions.create(scope: "", period: "month", amount: "1", planning_method: "revenue_expense").budget
    assert @actions.forecast(budget.id, inputs: {"expected_revenue" => "5000", "cost_of_goods" => "1000", "fixed_operating_expenses" => "1500",
                                                 "tax_reserve" => "600", "cash_reserve" => "200"}).ok
    spend("Salary", "2500.00")
    spend("Housing", "-1200.00")
    status = @actions.dashboard(budget.id)
    assert_equal 2500.to_d, status[:planned][:operating_profit]
    assert_equal 1700.to_d, status[:planned][:net_cash_impact], "tax and cash reserves are not operating expenses"
    assert_equal 2500.to_d, status[:actual_revenue]
    assert_equal 1200.to_d, status[:actual_expenses]
    assert_equal(-1200.to_d, status[:operating_result_variance])
    assert_not @actions.percentage(budget.id, label: "X", percent: "5").ok, "not a percentage budget"
  end

  test "W12: named revenue & expense lines get their own actual, independent of the aggregate totals" do
    budget = @actions.create(scope: "", period: "month", amount: "1", planning_method: "revenue_expense").budget
    assert @actions.forecast(budget.id, inputs: {"expected_revenue" => "5000", "fixed_operating_expenses" => "1500"}).ok
    assert_not @actions.forecast_line(budget.id, label: "Salary", amount: "4000", kind: "bogus").ok, "unknown kind is invalid"
    assert @actions.forecast_line(budget.id, label: "Salary", amount: "4000", kind: "revenue", category: "Salary").ok
    assert @actions.forecast_line(budget.id, label: "Rent", amount: "1200", kind: "expense", category: "Housing").ok
    manual = @actions.forecast_line(budget.id, label: "Side hustle", amount: "500", kind: "revenue")
    assert manual.ok, "a line without a category is tracked manually"
    spend("Salary", "4200.00")
    spend("Housing", "-1150.00")
    status = @actions.dashboard(budget.id)
    lines = status[:lines].index_by { |line| line[:label] }
    assert_equal({planned: 4000.to_d, actual: 4200.to_d, variance: 200.to_d}, lines.fetch("Salary").slice(:planned, :actual, :variance))
    assert_equal({planned: 1200.to_d, actual: 1150.to_d, variance: -50.to_d}, lines.fetch("Rent").slice(:planned, :actual, :variance))
    assert_nil lines.fetch("Side hustle")[:actual], "no category means no actual, not zero"
    assert_includes status[:issues], Finance::BudgetMethods.issue("missing_category", "Side hustle", "warning")
    assert @actions.remove_allocation(budget.id, label: "Side hustle").ok
    assert_equal 2, @actions.dashboard(budget.id)[:lines].size
  end

  test "hybrid: components are checked for compatibility and a daily cap is monitored" do
    refused = @actions.create(scope: "", period: "month", amount: "900", planning_method: "hybrid", components: %w[category envelope])
    assert_not refused.ok
    assert_match I18n.t("budget_planning.issues.multiple_allocation_bases"), errors_of(refused)
    budget = @actions.create(scope: "", period: "month", amount: "900", planning_method: "hybrid", components: %w[category simple]).budget
    assert_equal %w[category simple], budget.components
    assert @actions.allocate(budget.id, label: "Food & dining", amount: "600").ok
    assert_not @actions.set_limit(budget.id, amount: "1000", window: "day").ok, "a cap above the whole budget contradicts it"
    assert @actions.set_limit(budget.id, amount: "30", window: "day").ok
    spend("Food & dining", "-45.00")
    status = @actions.dashboard(budget.id)
    assert_equal "overspent", status[:limit][:level]
    assert_equal "day", status[:limit][:window]
    assert_equal "overspent", status[:level]
    assert_not @actions.set_components(budget.id, components: %w[zero_based goal]).ok
  end

  test "a planning currency is validated, and spending without an exchange rate is never valued 1:1" do
    assert_not @actions.create(scope: "", period: "month", amount: "100", currency: "XYZ").ok
    budget = @actions.create(scope: "", period: "month", amount: "100", currency: "eur").budget
    assert_equal "EUR", budget.planning_currency
    spend("Food & dining", "-30.00") # a USD transaction; the test database has no USD/EUR rate
    status = @actions.dashboard(budget.id)
    assert_equal 0.to_d, status[:actual]
    assert_equal 1, status[:fx][:missing]
    assert_equal "EUR", status[:currency]
  end
end
