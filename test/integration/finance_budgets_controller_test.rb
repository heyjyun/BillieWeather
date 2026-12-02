require "test_helper"

# Finance::BudgetsController: create (category/project/everything scope), update (amount, alert,
# period only — scope isn't editable), destroy, scoping to the signed-in user, invalid params, and
# the audit trail. The happy path (one create, 90% warning) is already covered end to end in
# finance_manual_bookkeeping_test.rb; this file is the dedicated, exhaustive pass.
class FinanceBudgetsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @other = create(:onboarded_user, usage_region: "US")
    sign_in @user
  end

  test "creating a category-scoped budget" do
    post finance_budgets_path, params: {budget: {scope: "category:Food & dining", period: "month", amount: "100.00", alert_percent: "80"}}
    assert_redirected_to finance_budgets_path
    budget = @user.finance_budgets.sole
    assert_equal "Food & dining", budget.category
    assert_nil budget.project_id
    assert_equal "month", budget.period
    assert_equal 100.0, budget.amount.to_f
    assert_equal 80, budget.alert_percent
  end

  test "creating a project-scoped budget" do
    trip = Finance::Project.create!(user: @user, name: "Japan trip")
    post finance_budgets_path, params: {budget: {scope: "project:#{trip.id}", period: "year", amount: "4000"}}
    assert_redirected_to finance_budgets_path
    budget = @user.finance_budgets.sole
    assert_equal trip.id, budget.project_id
    assert_nil budget.category
    assert_equal 90, budget.alert_percent, "defaults to 90 when not given (see Finance::Domain.budget_status default)"
  end

  test "an empty scope creates an everything budget, and amount accepts thousands separators" do
    post finance_budgets_path, params: {budget: {scope: "", period: "month", amount: "1,000.00", alert_percent: "90"}}
    assert_redirected_to finance_budgets_path
    budget = @user.finance_budgets.sole
    assert_nil budget.category
    assert_nil budget.project_id
    assert_equal 1000.0, budget.amount.to_f
  end

  test "a project scope can't reach another user's project" do
    their_trip = Finance::Project.create!(user: @other, name: "Not yours")
    post finance_budgets_path, params: {budget: {scope: "project:#{their_trip.id}", period: "month", amount: "100"}}
    assert_response :not_found
    assert_equal 0, @user.finance_budgets.count
  end

  test "an invalid budget is not saved and the reason is shown" do
    post finance_budgets_path, params: {budget: {scope: "", period: "month", amount: "-5", alert_percent: "90"}}
    assert_redirected_to finance_budgets_path
    assert flash[:alert].present?
    assert_equal 0, @user.finance_budgets.count
  end

  test "update changes amount, alert_percent and period, but not the scope" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    patch finance_budget_path(budget), params: {budget: {scope: "category:Housing", period: "year", amount: "250", alert_percent: "75"}}
    assert_redirected_to finance_budgets_path
    budget.reload
    assert_equal "Food & dining", budget.category, "scope is set only on create"
    assert_equal "year", budget.period
    assert_equal 250.0, budget.amount.to_f
    assert_equal 75, budget.alert_percent
  end

  test "update rejects an invalid change and keeps the original values" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    patch finance_budget_path(budget), params: {budget: {amount: "0", alert_percent: "90"}}
    assert_redirected_to finance_budgets_path
    assert flash[:alert].present?
    assert_equal 100.0, budget.reload.amount.to_f
  end

  test "a person can't update another user's budget" do
    theirs = Finance::Budget.create!(user: @other, period: "month", amount: 100, alert_percent: 90)
    patch finance_budget_path(theirs), params: {budget: {amount: "50", alert_percent: "90"}}
    assert_response :not_found
    assert_equal 100.0, theirs.reload.amount.to_f
  end

  test "a person can't destroy another user's budget" do
    theirs = Finance::Budget.create!(user: @other, period: "month", amount: 100, alert_percent: 90)
    delete finance_budget_path(theirs)
    assert_response :not_found
    assert Finance::Budget.exists?(theirs.id)
  end

  test "destroy removes the budget" do
    budget = Finance::Budget.create!(user: @user, period: "month", amount: 100, alert_percent: 90)
    delete finance_budget_path(budget)
    assert_redirected_to finance_budgets_path
    assert_not Finance::Budget.exists?(budget.id)
  end

  test "create, update and destroy are each written to the audit log" do
    post finance_budgets_path, params: {budget: {scope: "category:Food & dining", period: "month", amount: "100", alert_percent: "90"}}
    budget = @user.finance_budgets.sole
    created = Finance::AuditEvent.where(user: @user, subject_type: "Budget", subject_id: budget.id.to_s, action: "create").sole
    assert_equal "Food & dining", created.summary

    patch finance_budget_path(budget), params: {budget: {amount: "150", alert_percent: "90"}}
    updated = Finance::AuditEvent.where(user: @user, subject_type: "Budget", subject_id: budget.id.to_s, action: "update").sole
    assert_equal({"amount" => "100.0"}, updated.changes_data["before"])
    assert_equal({"amount" => "150.0"}, updated.changes_data["after"])

    delete finance_budget_path(budget)
    assert Finance::AuditEvent.where(user: @user, subject_type: "Budget", subject_id: budget.id.to_s, action: "delete").exists?
  end

  test "index shows each budget's status for the given day" do
    cash = Finance::BankAccount.create!(user: @user, identity_key: "c" * 64, bank_name: "Synthetic Bank", name: "Wallet", currency: "USD", last4: "1234", kind: "cash")
    Finance::Transaction.create!(user: @user, bank_account: cash, entry_origin: "manual", kind: "expense", amount: "-95.00", booked_on: @user.finance_today, description: "Synthetic", category: "Food & dining", category_source: "user")
    Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    get finance_budgets_path
    assert_response :success
    assert_select "#budget-table .bw-budget-warning", 1
  end
end
