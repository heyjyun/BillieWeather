require "test_helper"

# Template Library API (§5): system library + search, system and personal drafts, personal template
# create/edit/duplicate/delete, and owner isolation (another user's template is a 404 for every action).
class Finance::BudgetTemplatesControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @other = create(:onboarded_user, usage_region: "US")
    sign_in @user
    get finance_budgets_path # establish the session cookie, as test/integration/budget_security_test.rb does
    assert_response :success
  end

  test "library lists and searches system and personal templates" do
    get finance_budget_template_library_path
    assert_response :success
    body = response.parsed_body
    assert_equal Finance::BudgetTemplate.system_templates.size, body["count"]
    assert body["templates"].none? { |t| t.key?("blueprint") }
    get finance_budget_template_library_path(q: "japan trip")
    assert_equal "international_trip", response.parsed_body["templates"].first["id"]
    get finance_budget_template_library_path(category: "travel")
    assert response.parsed_body["templates"].all? { |t| t["category"] == "travel" }
    post finance_budget_templates_path(format: :json), params: {template: {name: "Costco run", keywords: ["costco"], draft: {method: "simple", period: {kind: "weekly"}}}}, as: :json
    assert_response :created
    get finance_budget_template_library_path(q: "costco")
    assert_equal ["Costco run"], response.parsed_body["templates"].map { |t| t["name"] }
  end

  test "system drafts are method-specific and unknown ids are 404" do
    get finance_budget_template_system_draft_path("emergency_fund")
    assert_response :success
    draft = response.parsed_body["budget"]
    assert_equal "goal", draft["method"]
    assert_equal "until_goal_reached", draft.dig("period", "kind")
    assert_nil draft.dig("goal", "targetMinor")
    get finance_budget_template_system_draft_path("freelance_income_expenses")
    assert response.parsed_body.dig("budget", "forecast").key?("expectedRevenueMinor")
    get finance_budget_template_system_draft_path("not_a_template")
    assert_response :not_found
  end

  test "personal template create from a budget and from a draft, edit, duplicate, reuse and delete" do
    budget = @user.finance_budgets.create!(period: "year", amount: 1234, alert_percent: 75)
    post finance_budget_templates_path(format: :json), params: {template: {budget_id: budget.id, name: "Yearly", category: "financial_goals"}}
    assert_response :created
    saved = response.parsed_body
    assert_equal "financial_goals", saved["category"]
    assert_equal 123400, saved.dig("plan", "amountMinor")

    draft = {method: "envelope", period: {kind: "custom_range", startsOn: "2026-12-20", endsOn: "2027-01-04"}, view: "card",
             allocations: [{key: "gifts", label: "Gifts", kind: "spending", categories: ["Shopping"], plannedMinor: 20000}], rollover: {mode: "surplus", perLine: true}}
    post finance_budget_templates_path(format: :json), params: {template: {name: "Holidays", draft: draft}}, as: :json
    assert_response :created
    id = response.parsed_body["id"]
    patch finance_budget_template_path(id, format: :json), params: {template: {name: "Holidays 2027", draft: draft.merge(view: "table")}}, as: :json
    assert_response :success
    assert_equal "table", response.parsed_body.dig("plan", "view")
    get draft_finance_budget_template_path(id)
    plan = response.parsed_body["plan"]
    assert_equal @user.finance_today.iso8601, plan.dig("period", "startsOn")
    assert_equal (@user.finance_today + 15).iso8601, plan.dig("period", "endsOn")
    post duplicate_finance_budget_template_path(id), params: {template: {name: "Holidays copy"}}, as: :json
    assert_response :created
    assert_equal "Holidays copy", response.parsed_body["name"]
    patch finance_budget_template_path(id, format: :json), params: {template: {draft: draft.merge(view: "radar")}}, as: :json
    assert_response :unprocessable_entity
    get finance_budget_templates_path(format: :json)
    assert_equal ["Holidays 2027", "Holidays copy", "Yearly"], response.parsed_body["templates"].map { |t| t["name"] }
    delete finance_budget_template_path(id, format: :json)
    assert_response :no_content
  end

  test "another user's templates are 404 for every action and are never listed" do
    mine = Finance::BudgetTemplate.from_draft(@other, {"method" => "simple", "period" => {"kind" => "month"}}, name: "Theirs")
    mine.save!
    get finance_budget_template_path(mine, format: :json)
    assert_response :not_found
    get draft_finance_budget_template_path(mine)
    assert_response :not_found
    patch finance_budget_template_path(mine, format: :json), params: {template: {name: "Mine now"}}, as: :json
    assert_response :not_found
    post duplicate_finance_budget_template_path(mine), as: :json
    assert_response :not_found
    delete finance_budget_template_path(mine, format: :json)
    assert_response :not_found
    foreign_budget = @other.finance_budgets.create!(period: "month", amount: 5, alert_percent: 90)
    post finance_budget_templates_path(format: :json), params: {template: {budget_id: foreign_budget.id, name: "Stolen"}}, as: :json
    assert_response :not_found
    get finance_budget_templates_path(format: :json)
    assert_equal [], response.parsed_body["templates"]
    get finance_budget_template_library_path(q: "Theirs")
    assert_equal [], response.parsed_body["templates"]
    assert_equal "Theirs", mine.reload.name
  end
end
