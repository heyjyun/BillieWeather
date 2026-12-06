require "test_helper"

class FinanceBudgetPlanningTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:onboarded_user)
    sign_in @user
    post finance_budgets_path, params: {budget: {period: "month", amount: "110", planning_method: "zero_based"}}
    @budget = @user.finance_budgets.sole
  end

  def change(operation, **values)
    patch finance_budget_path(@budget), params: {budget: values.merge(operation: operation)}
  end

  test "allocations preserve cents and sum, and rejected changes leave no partial write or revision" do
    change("allocate", label: "Food", amount: "60.99")
    change("allocate", label: "Travel", amount: "40.01")
    change("transfer", from_label: "Food", to_label: "Travel", amount: "5.01")
    assert_equal({"Food" => BigDecimal("55.98"), "Travel" => BigDecimal("45.02")}, @budget.allocations.pluck(:label, :planned_amount).to_h)
    %w[99 1.005].each { |value| change("transfer", from_label: "Food", to_label: "Travel", amount: value) }
    change("transfer", from_label: "Food", to_label: "Food", amount: "1")
    change("allocate", label: "New", amount: "10")
    assert_equal 3, @budget.revisions.count
    assert_equal 2, @budget.allocations.count
    assert_equal 101.to_d, @budget.allocations.sum(:planned_amount)
  end

  test "goal and lifecycle changes survive reload and appear only to the owner" do
    change("goal", target_amount: "99.99", target_date: "2027-04-15", frequency: "weekly")
    assert_equal Date.new(2027, 4, 15), @budget.reload.goal.target_date
    assert_equal "draft", @budget.status, "a zero-based budget starts as a draft"
    change("transition", status: "active")
    assert_equal "draft", @budget.reload.status, "an unbalanced zero-based plan cannot be activated"
    change("allocate", label: "Everything", amount: "110")
    change("transition", status: "active")
    change("transition", status: "paused", reason: "Seasonal pause")
    change("transition", status: "draft")
    assert_equal "paused", @budget.reload.status
    assert_equal 4, @budget.revisions.count
    get finance_budgets_path(plan: @budget.id)
    assert_response :success
    assert_select "#budget-plan li", /Seasonal pause/
    assert_select "#budget-plan input[value='99.99']"

    other = create(:onboarded_user)
    sign_in other
    get finance_budgets_path(plan: @budget.id)
    assert_response :not_found
    sign_in other
    change("allocate", label: "Foreign", amount: "5")
    assert_response :not_found
    assert_not @budget.allocations.exists?(label: "Foreign")
  end
  test "percentage and business projections preserve explicit assumptions, including a zero contribution" do
    @budget.update_column(:method, "hybrid")
    change("percentage", label: "Food", percent: "12.25")
    change("percentage", label: "Other", percent: "90")
    assert_equal({"Food" => "12.25"}, @budget.reload.method_inputs.fetch("percentages"))
    assert_equal BigDecimal("13.48"), @budget.percentage_plan[:allocations].first[:planned]
    change("forecast", forecast: {expected_revenue: "125", cost_of_goods: "25", fixed_operating_expenses: "10", tax_reserve: "5"})
    assert_equal 85.to_d, @budget.reload.revenue_forecast[:net_cash_impact]
    change("goal", target_amount: "100", target_date: "2026-03-01", frequency: "weekly")
    assert_nil @budget.reload.goal_projection(Date.new(2026, 2, 1))
    change("contributed", amount: "24.00")
    projection = @budget.reload.goal_projection(Date.new(2026, 2, 1))
    assert_equal 76.to_d, projection[:remaining]
    assert_equal 19.to_d, projection[:required_contribution]
    get finance_budgets_path(plan: @budget.id)
    assert_response :success
    assert_select "input[name='budget[forecast][cost_of_goods]']"
  end
end
