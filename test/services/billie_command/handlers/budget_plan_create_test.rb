require "test_helper"

# Billie Command → Finance::BudgetDrafts (§9.4/§9.5, §11 "Create with Billie", §12): whole-plan proposals, saved drafts,
# activation and discard. No language model is involved: steps are given as typed registry parameters, the way the
# shared interpreter hands them over.
class BillieCommandBudgetPlanCreateTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
  end

  def gateway = BillieCommand::Gateway.new(user: @user, urls: ->(name, **) { "/#{name}" })

  def propose(intent, params)
    g = gateway
    g.propose([{intent: intent, parameters: params.deep_stringify_keys}.stringify_keys], label: "budget plan create test")
    g.events.log.last
  end

  def confirm(preview, acknowledged: false)
    g = gateway
    g.confirm(preview[:execution_id], preview[:payload]["token"], **(acknowledged ? {acknowledged: true} : {}))
    g.events.log.last
  end

  def undo(completed)
    g = gateway
    g.undo(completed.dig(:payload, :undo, :token))
    g.events.log.last[:event]
  end

  ENVELOPES = {method: "envelope", budget_period: "month", amount: "300", name: "Groceries",
               lines: [{label: "Market", amount: "180"}, {label: "Bakery", amount: "120"}]}.freeze

  test "a whole plan is previewed without any write, saved as a draft only after confirmation, and undone safely" do
    preview = propose("budget.plan_create", ENVELOPES)
    assert_equal "command.confirmation_required", preview[:event], preview.inspect
    assert_equal 0, @user.finance_budgets.count, "a proposal never writes"
    completed = confirm(preview)
    assert_equal "command.completed", completed[:event], completed.inspect
    budget = @user.finance_budgets.sole
    assert_equal "draft", budget.status, "plan_create never activates"
    assert_equal "envelope", budget.planning_method
    assert_equal({"Market" => 180.to_d, "Bakery" => 120.to_d}, budget.allocations.to_h { |row| [row.label, row.planned_amount] })
    assert_equal "command.undone", undo(completed)
    assert_equal 0, @user.finance_budgets.count
  end

  test "creating and activating at once is high risk and needs the explicit acknowledgement" do
    preview = propose("budget.plan_create_and_activate", ENVELOPES)
    assert_equal "command.confirmation_required", preview[:event], preview.inspect
    assert_not_equal "command.completed", confirm(preview)[:event], "no activation without the explicit tick"
    assert_equal 0, @user.finance_budgets.count
    completed = confirm(propose("budget.plan_create_and_activate", ENVELOPES), acknowledged: true)
    assert_equal "command.completed", completed[:event], completed.inspect
    assert_equal "active", @user.finance_budgets.sole.status
  end

  test "an unbalanced zero-based plan can be saved as a draft but never activated" do
    plan = {method: "zero_based", budget_period: "month", amount: "1000", lines: [{label: "Rent", amount: "600", kind: "spending"}]}
    refused = propose("budget.plan_create_and_activate", plan)
    assert_not_equal "command.confirmation_required", refused[:event], refused.inspect
    assert_equal 0, @user.finance_budgets.count
    saved = confirm(propose("budget.plan_create", plan))
    assert_equal "command.completed", saved[:event], saved.inspect
    assert_equal "draft", @user.finance_budgets.sole.status
  end

  test "an unknown category becomes a question, not a guess" do
    asked = propose("budget.plan_create", ENVELOPES.merge(lines: [{label: "Food", amount: "50", category: "No Such Category Here"}]))
    assert_equal "command.clarification_required", asked[:event], asked.inspect
    assert_equal 0, @user.finance_budgets.count
  end

  test "a saved draft is activated or discarded by name; discard can be undone" do
    confirm(propose("budget.plan_create", ENVELOPES))
    budget = @user.finance_budgets.sole
    discard = confirm(propose("budget.draft_discard", name: "groceries"), acknowledged: true)
    assert_equal "command.completed", discard[:event], discard.inspect
    assert_equal 0, @user.finance_budgets.count
    assert_equal "command.undone", undo(discard)
    restored = @user.finance_budgets.sole
    assert_equal "draft", restored.status
    assert_not_equal budget.id, restored.id
    activated = confirm(propose("budget.draft_activate", name: "Groceries"), acknowledged: true)
    assert_equal "command.completed", activated[:event], activated.inspect
    assert_equal "active", restored.reload.status
  end

  test "with several drafts and no name, Billie asks which one" do
    confirm(propose("budget.plan_create", ENVELOPES))
    confirm(propose("budget.plan_create", ENVELOPES.merge(name: "Holiday", budget_period: "year")))
    asked = propose("budget.draft_activate", {})
    assert_equal "command.clarification_required", asked[:event], asked.inspect
    assert_equal %w[draft draft], @user.finance_budgets.pluck(:status)
  end

  test "another person's draft cannot be activated" do
    other = create(:onboarded_user)
    foreign = other.finance_budgets.create!(period: "month", amount: 300, method: "envelope", status: "draft", name: "Foreign")
    asked = propose("budget.draft_activate", draft_id: foreign.id)
    assert_not_equal "command.confirmation_required", asked[:event], asked.inspect
    assert_equal "draft", foreign.reload.status
  end

  test "budget.query lists drafts with their lifecycle and never as live or over budget (S4)" do
    # A yearly active budget: a draft cannot share an active budget's scope and period until owner decision OD-1.
    @user.finance_budgets.create!(period: "year", amount: 10)
    confirm(propose("budget.plan_create", ENVELOPES))
    g = gateway
    g.propose([{"intent" => "budget.query", "parameters" => {}}], label: "query")
    card = g.events.log.last.dig(:payload, :cards, 0)
    assert card, g.events.log.last.inspect
    draft = card[:items].find { |item| item[:lifecycle] == "draft" }
    active = card[:items].find { |item| item[:lifecycle] == "active" }
    assert draft && active, card.inspect
    assert_equal false, draft[:monitored]
    assert_nil draft[:state]
    assert_nil draft[:spent]
    assert_equal 1, card[:active_count]
  end

  test "budget.dashboard shows a draft's lines without a spending state" do
    confirm(propose("budget.plan_create", ENVELOPES))
    budget = @user.finance_budgets.sole
    g = gateway
    g.propose([{"intent" => "budget.dashboard", "parameters" => {"budget_id" => budget.id}}], label: "dashboard")
    card = g.events.log.last.dig(:payload, :cards, 0)
    assert card, g.events.log.last.inspect
    assert_equal "budget_dashboard", card[:metric]
    assert_equal false, card[:monitored]
    assert_equal %w[Market Bakery].sort, card[:items].map { |item| item[:label] }.sort
    assert card[:items].none? { |item| item.key?(:spent) }
  end
end
