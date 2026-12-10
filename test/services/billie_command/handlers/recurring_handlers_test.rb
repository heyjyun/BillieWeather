require "test_helper"

# Unit tests for the recurring.* Billie Command handlers (Phase 2 of the Recurring & Bills
# redesign, docs/architecture/recurring-bills-redesign.md). These commands are not yet registered
# in BillieCommand::Registry (app/services/billie_command/registry.rb is claimed by another
# session as of 2026-12-02), so handlers are exercised directly: a real Context/EntityResolver
# built from a synthetic user, and a hand-built Step with a standalone (unregistered) Command.
class RecurringHandlersTest < ActiveSupport::TestCase
  include BillieCommand
  include BillieCommand::Handlers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Checking", custom_name: "Checking", account_type: "checking", currency: "USD")
    @savings = @user.finance_bank_accounts.create!(manual: true, name: "Savings", custom_name: "Savings", account_type: "savings", currency: "USD")
    @context = ContextBuilder.new(@user).build(locale: "en")
    @resolver = Execution::EntityResolver.new(@user, @context)
    @urls = ->(name, **params) { "/#{name}?#{params.to_query}" }
  end

  def handler(klass) = klass.new(user: @user, context: @context, resolver: @resolver, urls: @urls)

  def command(id, params)
    cmd = Registry::Command.new(id: id, type: "mutation", description: id, params: [], risk: "medium", handler: id)
    Execution::Validator::Step.new(command: cmd, params: params, issues: [], ambiguities: [])
  end

  test "recurring.create makes an expense rule and undo removes it" do
    step = command("recurring.create", {"kind" => "expense", "amount" => "1500", "account" => @checking.id.to_s,
      "category_hint" => "Rent", "frequency" => "monthly", "start_on" => Date.new(2026, 12, 1).iso8601, "name" => "Rent"})
    outcome = handler(RecurringCreate).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    saved = handler(RecurringCreate).execute(outcome)
    rule = @user.finance_recurring_rules.find_by(name: "Rent")
    assert rule
    assert_equal "expense", rule.template["kind"]
    assert_equal @checking.id, rule.template["account_id"]

    handler(RecurringCreate).undo(saved.undo)
    assert_nil @user.finance_recurring_rules.find_by(id: rule.id)
  end

  test "recurring.create refuses a cross-currency transfer" do
    eur = @user.finance_bank_accounts.create!(manual: true, name: "EUR", custom_name: "EUR", account_type: "checking", currency: "EUR")
    step = command("recurring.create", {"kind" => "transfer", "amount" => "100", "from_account" => @checking.id.to_s, "to_account" => eur.id.to_s,
      "frequency" => "monthly", "start_on" => Date.current.iso8601})
    assert_raises(Base::Refused) { handler(RecurringCreate).prepare(step) }
  end

  test "recurring.update changes amount and undo restores it" do
    rule = @user.finance_recurring_rules.create!(name: "Internet", frequency: "monthly", interval: 1, start_on: Date.new(2026, 12, 1),
      template: {"kind" => "expense", "amount" => "60.00", "account_id" => @checking.id})
    step = command("recurring.update", {"rule" => "Internet", "new_amount" => "65.00"})
    outcome = handler(RecurringUpdate).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    saved = handler(RecurringUpdate).execute(outcome)
    assert_equal "65.00", rule.reload.template["amount"]

    handler(RecurringUpdate).undo(saved.undo)
    assert_equal "60.00", rule.reload.template["amount"]
  end

  test "recurring.pause and recurring.resume toggle paused, refusing a no-op" do
    rule = @user.finance_recurring_rules.create!(name: "Gym", frequency: "monthly", interval: 1, start_on: Date.new(2026, 12, 1),
      template: {"kind" => "expense", "amount" => "40.00", "account_id" => @checking.id})
    pause_step = command("recurring.pause", {"rule" => "Gym"})
    outcome = handler(RecurringPause).prepare(pause_step)
    handler(RecurringPause).execute(outcome)
    assert rule.reload.paused

    assert_raises(Base::Refused) { handler(RecurringPause).prepare(pause_step) }

    resume_step = command("recurring.resume", {"rule" => "Gym"})
    outcome = handler(RecurringPause).prepare(resume_step)
    handler(RecurringPause).execute(outcome)
    assert_not rule.reload.paused
  end

  test "recurring.skip advances next_on without posting a transaction" do
    rule = @user.finance_recurring_rules.create!(name: "Subscription", frequency: "monthly", interval: 1, start_on: Date.new(2026, 11, 1),
      template: {"kind" => "expense", "amount" => "10.00", "account_id" => @checking.id})
    step = command("recurring.skip", {"rule" => "Subscription"})
    outcome = handler(RecurringSkip).prepare(step)
    before_next_on = rule.next_on
    handler(RecurringSkip).execute(outcome)
    rule.reload
    assert_not_equal before_next_on, rule.next_on
    assert_equal 0, @user.finance_transactions.where(recurring_rule_id: rule.id).count
  end

  test "recurring.confirm posts the next due occurrence once and refuses a repeat" do
    rule = @user.finance_recurring_rules.create!(name: "Paycheck", frequency: "monthly", interval: 1, start_on: @user.finance_today,
      template: {"kind" => "income", "amount" => "4000.00", "account_id" => @checking.id})
    step = command("recurring.confirm", {"rule" => "Paycheck"})
    outcome = handler(RecurringConfirm).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    handler(RecurringConfirm).execute(outcome)
    assert_equal 1, @user.finance_transactions.where(recurring_rule_id: rule.id).count

    assert_raises(Base::Refused) { handler(RecurringConfirm).prepare(step) }
  end

  test "recurring.confirm previews and links an existing payment without skipping later overdue dates" do
    first = @user.finance_today.prev_month
    rule = @user.finance_recurring_rules.create!(name: "Internet", frequency: "monthly", interval: 1, start_on: first,
      template: {"kind" => "expense", "amount" => "60", "account_id" => @checking.id})
    statement = @user.finance_statements.create!(filename: "test.csv", currency: "USD", sha256: "a" * 64, transaction_count: 1, bank_account: @checking)
    payment = @user.finance_transactions.create!(bank_account: @checking, statement: statement, booked_on: first, description: "Internet", amount: "-60",
      category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "import")
    action = handler(RecurringConfirm)
    outcome = action.prepare(command("recurring.confirm", {"rule" => "Internet"}))
    assert_equal "update", outcome.operations.sole[:op]
    assert_equal payment.id.to_s, outcome.operations.sole.dig(:target, :id)
    action.execute(outcome)
    assert_equal rule.id, payment.reload.recurring_rule_id
    assert_equal payment.id, @user.finance_transactions.sole.id
    assert_equal first.next_month, rule.reload.next_on
  end

  # PWA-050 (audit A04c-05): RecurringPoster can post an earlier date and then stop at a pending smart_match date
  # without advancing next_on; confirm must then target the first due date that is not yet posted, not refuse.
  test "recurring.confirm skips a due date that is already posted when next_on did not advance" do
    first = @user.finance_today.prev_month
    rule = @user.finance_recurring_rules.create!(name: "Phone", frequency: "monthly", interval: 1, start_on: first,
      template: {"kind" => "expense", "amount" => "45", "account_id" => @checking.id})
    @user.finance_transactions.create!(bank_account: @checking, booked_on: first, description: "Phone", amount: "-45",
      category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "recurring", recurring_rule: rule, recurring_on: first)
    assert_equal first, rule.reload.next_on
    second = Finance::Domain.next_occurrence(first, first, "monthly", 1)
    assert_equal [first, second], rule.due_dates(@user.finance_today)

    action = handler(RecurringConfirm)
    outcome = action.prepare(command("recurring.confirm", {"rule" => "Phone"}))
    assert_equal second, outcome.data[:date]
    action.execute(outcome)
    assert_equal [first, second], @user.finance_transactions.where(recurring_rule_id: rule.id).order(:recurring_on).pluck(:recurring_on)
  end

  # Review of PWA-050: the picker must use the same scope as the already_posted guard and the unique index, so a
  # soft-deleted entry for the first date makes confirm skip to the next date instead of refusing.
  test "recurring.confirm skips a due date whose entry is soft-deleted" do
    first = @user.finance_today.prev_month
    rule = @user.finance_recurring_rules.create!(name: "Phone", frequency: "monthly", interval: 1, start_on: first,
      template: {"kind" => "expense", "amount" => "45", "account_id" => @checking.id})
    @user.finance_transactions.create!(bank_account: @checking, booked_on: first, description: "Phone", amount: "-45",
      category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "recurring", recurring_rule: rule,
      recurring_on: first, deleted_at: Time.current)
    second = Finance::Domain.next_occurrence(first, first, "monthly", 1)

    outcome = handler(RecurringConfirm).prepare(command("recurring.confirm", {"rule" => "Phone"}))
    assert_equal second, outcome.data[:date]
  end
end
