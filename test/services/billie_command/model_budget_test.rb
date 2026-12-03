require "test_helper"

class BillieCommandModelBudgetTest < ActiveSupport::TestCase
  test "a reported overage reduces admission for all subsequent cases and repairs" do
    budget = BillieCommand::Evals::ModelBudget.new(limit_micros: 20)
    budget.reserve!(8)
    budget.settle!(reserved: 8, observed: 17)
    assert_equal 9, budget.overage_micros
    assert_equal :limit_reached, assert_raises(Ai::Error) { budget.reserve!(4) }.code
    budget.reserve!(3)
  end

  test "unknown prices fail closed and every reservation uses the same invocation ceiling" do
    budget = BillieCommand::Evals::ModelBudget.new(limit_micros: 10)
    assert_equal :billing_unavailable, assert_raises(Ai::Error) { budget.reserve!(nil) }.code
    budget.reserve!(6)
    assert_equal :limit_reached, assert_raises(Ai::Error) { budget.reserve!(5) }.code
    budget.reserve!(4)
    assert_equal 10, budget.reserved_micros
    assert_raises(ArgumentError) { BillieCommand::Evals::ModelBudget.new(limit_micros: 0) }
  end
end
