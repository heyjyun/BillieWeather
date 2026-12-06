require "test_helper"

# budget.delete: the Budget Engine's own delete (Finance::BudgetActions) behind Billie Command's preview, explicit
# acknowledgement, audit and undo. Structured steps via Gateway#propose; no provider is involved.
class BillieCommandBudgetDeleteTest < ActiveSupport::TestCase
  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }

  setup do
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @dining = @user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 500, alert_percent: 75)
  end

  def propose(params, user: @user)
    BillieCommand::Gateway.new(user: user, urls: URLS).tap { |g| g.propose([{"intent" => "budget.delete", "parameters" => params}], label: "test:budget.delete") }.events.log.last
  end

  def confirm(event, acknowledged:)
    BillieCommand::Gateway.new(user: @user, urls: URLS).tap { |g| g.confirm(event[:execution_id], event[:payload]["token"], acknowledged: acknowledged) }.events.log.last
  end

  test "previews the deletion, needs explicit acknowledgement, deletes through BudgetActions with an audit event, and undo restores it" do
    actions = Finance::BudgetActions.new(@user)
    assert actions.allocate(@dining.id, label: "Groceries", amount: "12.34").ok
    assert actions.set_goal(@dining.id, target_amount: "120", frequency: "weekly").ok

    preview = propose({"category" => "Food & dining"})
    assert_equal "command.confirmation_required", preview[:event], preview.inspect
    assert_equal ["explicit", "500.00"], [preview[:payload]["confirmation"], preview[:payload]["cards"].first["changes"].first["before"]]
    assert_equal "acknowledgement_required", confirm(preview, acknowledged: false).dig(:params, :code)
    assert @user.finance_budgets.exists?(@dining.id)
    done = confirm(preview, acknowledged: true)
    assert_equal "command.completed", done[:event]
    refute @user.finance_budgets.exists?(@dining.id)
    assert_equal 1, Finance::AuditEvent.where(user: @user, subject_type: "Budget", action: "delete").count
    undone = BillieCommand::Gateway.new(user: @user, urls: URLS).tap { |g| g.undo(done.dig(:payload, :undo, :token)) }.events.log.last
    assert_equal "command.undone", undone[:event]
    restored = @user.finance_budgets.sole
    assert_equal BigDecimal("12.34"), restored.allocations.sole.planned_amount
    assert_equal "weekly", restored.goal.frequency
    assert_equal 2, restored.revisions.count
    assert_equal ["month", "Food & dining", BigDecimal(500), 75], [restored.period, restored.category, restored.amount, restored.alert_percent]
  end

  test "a budget that does not exist is asked about, and another person's budget is never reached" do
    assert_equal "command.clarification_required", propose({"category" => "Transport"})[:event]
    other = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    assert_equal "command.clarification_required", propose({"category" => "Food & dining"}, user: other)[:event]
    assert @user.finance_budgets.exists?(@dining.id)
  end

  test "it is not offered to AI agents" do
    refute_includes Ai::CommandTools.writes_for(%w[billie_budgets], capabilities: %w[budgets]).map(&:id), "budget.delete"
  end
end
