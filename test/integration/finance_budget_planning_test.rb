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
    assert_equal({"Food" => 55.98.to_d, "Travel" => 45.02.to_d}, @budget.allocations.pluck(:label, :planned_amount).to_h)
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
    change("transition", status: "paused", reason: "Seasonal pause")
    change("transition", status: "draft")
    assert_equal "paused", @budget.reload.status
    assert_equal 2, @budget.revisions.count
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
    assert_empty @budget.allocations
  end
end
