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

  test "budget.create accepts a project scope" do
    trip = Finance::Project.create!(user: @user, name: "Japan trip")
    step = command("budget.create", {"project" => trip.id.to_s, "amount" => "4000", "budget_period" => "year"})
    outcome = handler(BudgetSet).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    handler(BudgetSet).execute(outcome)
    budget = @user.finance_budgets.find_by(project_id: trip.id)
    assert budget
    assert_equal "year", budget.period
  end

  test "project budget adjustments use that project spending only when an existing budget is unavailable" do
    project = Finance::Project.create!(user: @user, name: "Expo")
    account = @user.finance_bank_accounts.create!(name: "Cash", manual: true, account_type: "checking", currency: "USD")
    [project, nil].each do |scope|
      @user.finance_transactions.create!(bank_account: account, project: scope, booked_on: @context.today.prev_month.beginning_of_month,
        amount: scope ? "-80" : "-900", entry_origin: "manual", kind: "expense", description: "Materials",
        category: Finance::Transaction::UNCATEGORIZED, category_source: "user")
    end
    validator = Execution::Validator.new(user: @user, context: @context)
    params = {"project" => project.id.to_s, "change_percent" => "10", "change_direction" => "decrease", "base" => "last_month_spending"}
    step = validator.step({"intent" => "budget.update", "parameters" => params, "missing_fields" => [], "ambiguities" => []})
    assert_empty step.issues
    preview = handler(BudgetSet).prepare(step)
    assert_equal [project.id.to_s, "USD", "80.00"], preview.card[:basis].values_at(:project_id, :currency, :amount)
    assert_equal "72.00", preview.data[:amount]
    Finance::Budget.create!(user: @user, project: project, period: "month", amount: 500, alert_percent: 90)
    assert_equal "450.00", handler(BudgetSet).prepare(step).data[:amount]
    step.params["category"] = "Housing"
    assert_raises(Base::Refused) { handler(BudgetSet).prepare(step) }
  end

  test "a project with zero spending or a rounded zero cannot produce a relative budget preview" do
    project = @user.finance_projects.create!(name: "Small project")
    step = command("budget.update", {"project" => project.id.to_s, "base" => "last_month_spending", "change_percent" => 99,
      "change_direction" => "decrease"})
    result = handler(BudgetSet).prepare(step)
    assert_equal "amount", result.clarifications.sole[:field]
    assert_empty result.operations
    account = @user.finance_bank_accounts.create!(name: "Cash", manual: true, account_type: "checking", currency: "USD")
    @user.finance_transactions.create!(bank_account: account, project: project, amount: "-0.01", booked_on: @context.today.prev_month,
      entry_origin: "manual", kind: "expense", description: "Small fee", category: Finance::Transaction::UNCATEGORIZED, category_source: "user")
    result = handler(BudgetSet).prepare(step)
    assert_equal "amount", result.clarifications.sole[:field]
    assert_empty result.operations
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

  # Finding S4 (spec §12): an archived budget is listed (with its lifecycle) but never as live or over
  # budget -- Billie must not tell a person they are over a budget they archived.
  test "budget.query never reports spend or a level for an archived budget" do
    over_budget = Finance::Budget.create!(user: @user, period: "month", category: "Housing", amount: 1, alert_percent: 90)
    assert Finance::BudgetActions.new(@user).transition_status(over_budget.id, status: "archived").ok
    card = handler(BudgetQuery).run(command("budget.query", {})).card
    item = card[:items].find { |i| i[:lifecycle] == "archived" }
    assert item, card.inspect
    assert_equal false, item[:monitored]
    assert_nil item[:spent]
    assert_nil item[:state]
    assert_equal 0, card[:active_count]
  end
end
