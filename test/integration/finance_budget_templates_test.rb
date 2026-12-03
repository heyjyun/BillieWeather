require "test_helper"

class FinanceBudgetTemplatesTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  test "personal template CRUD and draft reuse stay scoped to the owner" do
    user = create(:onboarded_user)
    sign_in user
    budget = user.finance_budgets.create!(period: "year", amount: 1234, alert_percent: 75)
    post finance_budget_templates_path(format: :json), params: {template: {budget_id: budget.id, name: "Travel"}}
    assert_response :created
    id = response.parsed_body.fetch("id")
    patch finance_budget_template_path(id, format: :json), params: {template: {name: "Summer trip", recommended_method: "goal"}}
    assert_response :success
    get draft_finance_budget_template_path(id)
    assert_equal "goal", response.parsed_body.dig("budget", "planning_method")
    assert_equal "1234.0", response.parsed_body.dig("budget", "amount")
    get finance_budgets_path(template_id: id)
    assert_response :success
    assert_select "option[value='goal'][selected]"
    assert_select "input[value='1234.0']"
    sign_in create(:onboarded_user)
    delete finance_budget_template_path(id, format: :json)
    assert_response :not_found
    sign_in user
    delete finance_budget_template_path(id, format: :json)
    assert_response :no_content
    assert_not Finance::BudgetTemplate.exists?(id)
  end
end
