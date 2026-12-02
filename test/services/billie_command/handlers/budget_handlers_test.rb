require "test_helper"

# Unit tests for the budget.create/budget.update/budget.query Billie Command handlers, now that they
# delegate to Finance::BudgetActions (app/services/finance/budget_actions.rb) instead of touching
# Finance::Budget directly. app/services/billie_command/registry.rb is claimed by another session as
# of 2026-12-02, so - same as test/services/billie_command/handlers/recurring_handlers_test.rb -
# these are exercised directly: a real Context/EntityResolver built from a synthetic user, and a
# hand-built Step with a standalone (unregistered) Command.
class BudgetHandlersTest < ActiveSupport::TestCase
  include BillieCommand
  include BillieCommand::Handlers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @context = ContextBuilder.new(@user).build(locale: "en")
    @resolver = Execution::EntityResolver.new(@user, @context)
    @urls = ->(name, **params) { "/#{name}?#{params.to_query}" }
  end

  def handler(klass) = klass.new(user: @user, context: @context, resolver: @resolver, urls: @urls)

  def command(id, params)
    cmd = Registry::Command.new(id: id, type: "mutation", description: id, params: [], risk: "medium", handler: id)
    Execution::Validator::Step.new(command: cmd, params: params, issues: [], ambiguities: [])
  end

  test "budget.create makes a category budget and undo removes it" do
    step = command("budget.create", {"category" => "Food & dining", "amount" => "300"})
    outcome = handler(BudgetSet).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    saved = handler(BudgetSet).execute(outcome)
    budget = @user.finance_budgets.find_by(category: "Food & dining")
    assert budget
    assert_equal 300.0, budget.amount.to_f
    assert_equal "Food & dining", Finance::AuditEvent.where(user: @user, action: "create", subject_type: "Budget").sole.summary

    handler(BudgetSet).undo(saved.undo)
    assert_nil @user.finance_budgets.find_by(id: budget.id)
  end

  test "budget.create accepts a project scope (not yet reachable from the registry, exercised directly)" do
    trip = Finance::Project.create!(user: @user, name: "Japan trip")
    step = command("budget.create", {"project" => trip.id.to_s, "amount" => "4000", "budget_period" => "year"})
    outcome = handler(BudgetSet).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    handler(BudgetSet).execute(outcome)
    budget = @user.finance_budgets.find_by(project_id: trip.id)
    assert budget
    assert_equal "year", budget.period
  end

  test "budget.update changes an existing budget's amount and undo restores it" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    step = command("budget.update", {"category" => "Food & dining", "amount" => "150"})
    outcome = handler(BudgetSet).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    saved = handler(BudgetSet).execute(outcome)
    assert_equal 150.0, budget.reload.amount.to_f

    handler(BudgetSet).undo(saved.undo)
    assert_equal 100.0, budget.reload.amount.to_f
  end

  test "budget.update on a nonexistent budget without a relative base asks for clarification" do
    step = command("budget.update", {"category" => "Food & dining", "amount" => "150"})
    outcome = handler(BudgetSet).prepare(step)
    assert outcome.clarify?
  end

  test "budget.create refuses an invalid amount rather than raising a database error" do
    step = command("budget.create", {"category" => "Food & dining", "amount" => "-5"})
    outcome = handler(BudgetSet).prepare(step)
    assert outcome.card
    assert_raises(Base::Refused) { handler(BudgetSet).execute(outcome) }
  end

  test "budget.query lists each budget's status, filtered by category when given" do
    cash = @user.finance_bank_accounts.create!(manual: true, name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD")
    Finance::Transaction.create!(user: @user, bank_account: cash, entry_origin: "manual", kind: "expense", amount: "-95.00", booked_on: @user.finance_today,
      description: "Synthetic", category: "Food & dining", category_source: "user")
    Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    Finance::Budget.create!(user: @user, period: "month", category: "Housing", amount: 500, alert_percent: 90)

    all = handler(BudgetQuery).run(command("budget.query", {})).card
    assert_equal 2, all[:count]

    filtered = handler(BudgetQuery).run(command("budget.query", {"category" => "Food & dining"})).card
    assert_equal 1, filtered[:count]
    assert_equal "warning", filtered[:items].first[:state]
  end
end
