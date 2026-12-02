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
end
