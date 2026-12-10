require "test_helper"
require "nokogiri"

# Finding A11-03 / S2: the server-rendered plan forms carry the budget version, so replaying a submitted form
# (double click, browser resubmit) is refused as stale instead of moving the amount twice.
class BudgetReplayTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    sign_in @user
    get finance_budgets_path
  end

  def form_params(form)
    form.css("input[name], select[name]").to_h { |field| [field["name"], field["value"] || field.at_css("option[selected]")&.[]("value") || field.at_css("option")&.[]("value")] }
  end

  test "the rendered transfer form carries a version, and a replay moves the amount once" do
    budget = @user.finance_budgets.create!(period: "month", amount: 100)
    budget.allocations.create!(label: "A", planned_amount: 50)
    budget.allocations.create!(label: "B", planned_amount: 0)
    get finance_budgets_path(plan: budget.id)
    assert_response :success
    form = Nokogiri::HTML(response.body).css("form").find { |f| f.at_css("input[name='budget[operation]'][value='transfer']") }
    assert form, "transfer form is rendered"
    params = form_params(form)
    assert params["budget[version]"].present?, "transfer form carries the budget version"
    params.merge!("budget[amount]" => "10", "budget[from_label]" => "A", "budget[to_label]" => "B")
    submit = {budget: params.select { |k, _| k.start_with?("budget[") }.transform_keys { |k| k[/\[(.*)\]/, 1] }}

    patch finance_budget_path(budget), params: submit
    first = budget.allocations.reload.to_h { |a| [a.label, a.planned_amount] }
    patch finance_budget_path(budget), params: submit
    assert_equal({"A" => 40, "B" => 10}, first)
    assert_equal({"A" => 40, "B" => 10}, budget.allocations.reload.to_h { |a| [a.label, a.planned_amount] }, "the replay was refused")
  end

  test "every operation form in the plan panel carries a version" do
    budget = @user.finance_budgets.create!(period: "month", amount: 100)
    budget.allocations.create!(label: "A", planned_amount: 50)
    budget.allocations.create!(label: "B", planned_amount: 0)
    get finance_budgets_path(plan: budget.id)
    forms = Nokogiri::HTML(response.body).css("#budget-plan form").select { |f| f.at_css("input[name='budget[operation]']") }
    assert_operator forms.size, :>=, 4
    missing = forms.reject { |f| f.at_css("input[name='budget[version]']") }.map { |f| f.at_css("input[name='budget[operation]']")["value"] }
    assert_empty missing
  end
end
