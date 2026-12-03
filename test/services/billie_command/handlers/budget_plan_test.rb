require "test_helper"

class BillieCommandBudgetPlanTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @budget = @user.finance_budgets.create!(period: "month", amount: 100)
  end

  def gateway
    BillieCommand::Gateway.new(user: @user, urls: ->(name, **) { "/#{name}" })
  end

  def propose(intent, params)
    g = gateway
    g.propose([{intent: intent, parameters: params.stringify_keys}.stringify_keys], label: "budget plan test")
    g.events.log.last
  end

  def confirm(intent, params)
    preview = propose(intent, params.merge(budget_id: @budget.id))
    assert_equal "command.confirmation_required", preview[:event], preview.inspect
    g = gateway
    g.confirm(preview[:execution_id], preview[:payload]["token"])
    completed = g.events.log.last
    assert_equal "command.completed", completed[:event], completed.inspect
    completed
  end

  def undo(completed)
    g = gateway
    g.undo(completed.dig(:payload, :undo, :token))
    g.events.log.last[:event]
  end

  test "confirmed transfers preserve the envelope total and undo restores both sides" do
    confirm("budget.allocate", label: "Food", amount: "40.22")
    confirm("budget.allocate", label: "Travel", amount: "30.78")
    moved = confirm("budget.transfer", from_label: "Food", to_label: "Travel", amount: "3.11")
    assert_equal [37.11.to_d, 33.89.to_d], @budget.allocations.pluck(:planned_amount)
    assert_equal "command.undone", undo(moved)
    assert_equal [40.22.to_d, 30.78.to_d], @budget.allocations.pluck(:planned_amount)
  end

  test "new allocations and goals have a lossless undo" do
    created = confirm("budget.allocate", label: "Trip", amount: "8.45")
    assert_equal "command.undone", undo(created)
    assert_empty @budget.allocations
    goal = confirm("budget.set_goal", target_amount: "99.99", target_date: "2027-05-02")
    assert_equal "2027-05-02", @budget.reload.goal.target_date.iso8601
    assert_equal "command.undone", undo(goal)
    assert_nil @budget.reload.goal
  end

  test "a foreign budget requires clarification and does not expose its identity" do
    foreign = create(:onboarded_user).finance_budgets.create!(period: "month", category: "Private budget", amount: 200)
    event = propose("budget.allocate", budget_id: foreign.id, label: "Food", amount: "2")
    assert_equal "command.clarification_required", event[:event], event.inspect
    refute_includes event.to_s, "Private budget"
  end
end
