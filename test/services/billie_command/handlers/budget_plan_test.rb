require "test_helper"

class BillieCommandBudgetPlanTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    # Plan lines need a line method (§6); a spending-limit budget gets its first line only through the method question below.
    @budget = @user.finance_budgets.create!(period: "month", amount: 100, method: "envelope")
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

  test "undo does not revive a rollover that expired before a command" do
    @budget.allocations.create!(label: "Food", planned_amount: 60)
    actions = Finance::BudgetActions.new(@user)
    travel_to Time.utc(2026, 11, 20, 18) do
      assert actions.set_envelope_rollover(@budget.id, label: "Food", amount: "5").ok
    end

    travel_to Time.utc(2026, 12, 20, 18) do
      completed = confirm("budget.set_envelope_rollover", label: "Food", amount: "12")
      assert_equal "12.0", @budget.reload.method_inputs.dig("envelope_rollover", "Food")
      assert_equal "command.undone", undo(completed)
      assert_empty @budget.reload.method_inputs.fetch("envelope_rollover")
    end
  end

  test "undo refuses an envelope rollover after its custom period ends" do
    @user.update!(time_zone: "UTC")
    Finance::Book.default_for(@user).update!(month_start_day: 15)
    @budget.allocations.create!(label: "Food", planned_amount: 60)
    completed = nil
    travel_to Time.utc(2026, 12, 14, 23, 59) do
      completed = confirm("budget.set_envelope_rollover", label: "Food", amount: "12")
    end

    travel_to Time.utc(2026, 12, 15, 0, 1) do
      assert_equal "command.failed", undo(completed)
      assert_equal "2026-11-15", @budget.reload.method_inputs.dig("envelope_rollover_periods", "Food")
      assert_empty @budget.envelope_rollover_for(Date.new(2026, 12, 15), 15)
    end
  end

  test "confirmed transfers preserve the envelope total and undo restores both sides" do
    confirm("budget.allocate", label: "Food", amount: "40.22")
    confirm("budget.allocate", label: "Travel", amount: "30.78")
    moved = confirm("budget.transfer", from_label: "Food", to_label: "Travel", amount: "3.11")
    assert_equal [BigDecimal("37.11"), BigDecimal("33.89")], @budget.allocations.pluck(:planned_amount)
    assert_equal "command.undone", undo(moved)
    assert_equal [BigDecimal("40.22"), BigDecimal("30.78")], @budget.allocations.pluck(:planned_amount)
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

  test "a line on a spending-limit budget asks which method to plan it with, then switches and allocates in one undoable change" do
    simple = @user.finance_budgets.create!(period: "year", amount: 100)
    asked = propose("budget.allocate", budget_id: simple.id, label: "Food", amount: "40")
    assert_equal "command.clarification_required", asked[:event], asked.inspect
    assert_equal "simple", simple.reload.planning_method
    assert_empty simple.allocations
    preview = propose("budget.allocate", budget_id: simple.id, label: "Food", amount: "40", method: "envelope")
    assert_equal "command.confirmation_required", preview[:event], preview.inspect
    g = gateway
    g.confirm(preview[:execution_id], preview[:payload]["token"])
    completed = g.events.log.last
    assert_equal "command.completed", completed[:event], completed.inspect
    assert_equal "envelope", simple.reload.planning_method
    assert_equal [["Food", 40.to_d]], simple.allocations.map { |row| [row.label, row.planned_amount] }
    assert_equal "command.undone", undo(completed)
    assert_equal "simple", simple.reload.planning_method
    assert_empty simple.allocations.reload
  end

  test "preview and execution parse amounts with one strict parser (S5)" do
    ["1,000.5.3", "1e3", "-5", "12.345"].each do |odd|
      outcome = propose("budget.allocate", budget_id: @budget.id, label: "Odd", amount: odd)
      assert_not_equal "command.confirmation_required", outcome[:event], "#{odd.inspect} must not reach a preview: #{outcome.inspect}"
    end
    assert_empty @budget.allocations.reload
    preview = propose("budget.allocate", budget_id: @budget.id, label: "Even", amount: "  12 ")
    assert_equal "command.confirmation_required", preview[:event], preview.inspect
  end
end
