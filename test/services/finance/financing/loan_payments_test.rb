require "test_helper"

# Finance::Financing::LoanPayments: the one source of loan payment allocations. Recurring loan payments are never
# posted as one full-principal transfer (any surface), unknown interest refuses instead of inventing a value, the
# canonical payment-event key makes every surface idempotent, earlier full-principal payments can be found and
# corrected (preview -> confirm -> audit -> undo), and the forecast counts a payment once. Synthetic data only.
class Finance::Financing::LoanPaymentsTest < ActiveSupport::TestCase
  LoanPayments = Finance::Financing::LoanPayments
  Recorder = Finance::Financing::RepaymentRecorder

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(current_balance: 5000, currency: "USD")
    @today = @user.finance_today
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD",
      opening_balance: 5000, opening_balance_on: @today - 60)
    @loan = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic car loan", account_type: "loan", currency: "USD",
      opening_balance: -12_000, opening_balance_on: @today - 60)
    @terms = Finance::LoanTerms.create!(user: @user, bank_account: @loan, contractual_rate: 6, payment_frequency: "monthly",
      scheduled_payment: "300", next_payment_on: @today - 1, origination_on: @today - 60, status: "active")
  end

  def rule!(servicing: {}, recording: "forecast_only")
    sync = Finance::Financing::LoanRecurringSync.new(@user)
    rule = sync.create!(@loan, @terms, @checking, confirmed: true, servicing: servicing)
    rule.update!(template: rule.template.merge("recording_method" => recording))
    rule
  end

  def owed = -Finance::BankAccount.balances_for(@user)[@loan.id].to_d

  def live_entries = Finance::Transaction.live.where(user_id: @user.id)

  test "mark as paid on Recurring & Bills posts the occurrence split, never the whole payment as principal" do
    rule = rule!
    result = Finance::RecurringPoster.call(user: @user, today: @today, rules: [rule], only_on: @today - 1)
    assert_equal({posted: 1, failed: []}, result)
    interest = BigDecimal("60.00") # 12,000 x 6% / 12
    assert_equal BigDecimal(12_000) - (BigDecimal(300) - interest), owed, "only the principal part reduces the loan"
    expense = live_entries.find_by!(kind: "expense", bank_account_id: @checking.id)
    assert_equal(-interest, expense.amount.to_d)
    assert_equal [rule.id, @today - 1], [expense.recurring_rule_id, expense.recurring_on], "the occurrence is marked paid"
    event = Finance::AuditEvent.find_by!(user_id: @user.id, subject_type: "LoanRepayment")
    assert_equal %w[schedule regular periodic], event.changes_data["after"].values_at("basis", "payment_type", "day_count")
    assert_equal rule.id, event.changes_data["after"]["recurring_rule_id"]

    again = Finance::RecurringPoster.call(user: @user, today: @today, rules: [rule], only_on: @today - 1)
    assert_equal 0, again[:posted]
    assert_equal 1, Finance::AuditEvent.where(user_id: @user.id, subject_type: "LoanRepayment").count
  end

  test "unknown interest records cash pending allocation exactly once and leaves principal unchanged" do
    @terms.update!(contractual_rate: nil)
    rule = rule!
    result = Finance::RecurringPoster.call(user: @user, today: @today, rules: [rule], only_on: @today - 1)
    assert_equal 1, result[:posted]
    assert_empty result[:failed]
    assert_equal BigDecimal(12_000), owed
    assert_equal ["adjustment"], live_entries.where(recurring_rule_id: rule.id).pluck(:kind)
    assert_match(/Financing/, I18n.t("billie.ledger.errors.loan_interest_unknown", locale: :en))
  end

  test "automatic recording posts due loan occurrences with escrow and fees from the rule, idempotent per event" do
    rule = rule!(servicing: {"escrow" => "40", "fees" => "5", "day_count" => "periodic"}, recording: "auto_record")
    assert_equal "345.0", rule.template["amount"], "rule amount = scheduled payment + escrow + fees"
    Finance::RecurringPoster.call(user: @user, today: @today)
    after = Finance::AuditEvent.find_by!(user_id: @user.id, subject_type: "LoanRepayment").changes_data["after"]
    assert_equal %w[345.0 240.0 60.0 5.0 40.0], after.values_at("payment", "principal", "interest", "fees", "escrow")
    assert_equal BigDecimal(11_760), owed
    # The modal recording the same date afterwards is matched to nothing (the occurrence is paid) and the poster replays.
    key = LoanPayments.event_key(rule, @today - 1)
    replay = Recorder.new(@user).record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today - 1, payment: "345",
      interest: "60", fees: "5", escrow: "40", client_key: key)
    assert replay.replayed
    assert_equal BigDecimal(11_760), owed
  end

  test "Billie recurring.confirm previews and posts the Financing Engine split" do
    rule = rule!
    gateway = BillieCommand::Gateway.new(user: @user, urls: ->(name, **params) { "/#{name}?#{params.to_query}" })
    gateway.propose([{"intent" => "recurring.confirm", "parameters" => {"rule" => rule.id.to_s}}], label: "confirm", current_page: "recurring")
    event = gateway.events.log.last
    assert_equal "command.confirmation_required", event[:event], event.inspect
    fields = event[:payload]["cards"].first.then { |card| (card["changes"] || card[:changes]).map { |change| (change["field"] || change[:field]).to_s } }
    assert_includes fields, "principal"
    assert_includes fields, "interest"
    confirmer = BillieCommand::Gateway.new(user: @user, urls: ->(name, **params) { "/#{name}?#{params.to_query}" })
    confirmer.confirm(event[:execution_id], event[:payload]["token"], acknowledged: true)
    assert_equal "command.completed", confirmer.events.log.last[:event], confirmer.events.log.last.inspect
    assert_equal BigDecimal(11_760), owed
  end

  test "a credit-card payment rule is not a loan rule and still posts as one transfer" do
    card = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic card", account_type: "credit_card", currency: "USD", opening_balance: -500)
    rule = @user.finance_recurring_rules.create!(name: "Card payment", frequency: "monthly", interval: 1, start_on: @today - 1,
      template: {"kind" => "transfer", "amount" => "100", "account_id" => @checking.id, "to_account_id" => card.id, "recording_method" => "smart_match"})
    refute LoanPayments.new(@user).loan_rule?(rule)
    Finance::RecurringPoster.call(user: @user, today: @today, rules: [rule], only_on: @today - 1)
    assert_equal BigDecimal(-400), Finance::BankAccount.balances_for(@user)[card.id].to_d
  end

  test "actual-day conventions count from the previous payment; missing period start stays unknown" do
    split = Finance::Financing::RepaymentSplit
    on = Date.new(2026, 3, 1)
    result = split.call(terms: @terms, owed: "10000", payment: "300", on: on, day_count: "actual_365", period_start: Date.new(2026, 2, 1))
    assert_equal BigDecimal("46.03"), result.value.interest # 10,000 x 6% x 28 / 365
    assert_equal 28, result.value.days
    assert_equal BigDecimal("46.67"), split.call(terms: @terms, owed: "10000", payment: "300", on: on, day_count: "actual_360", period_start: Date.new(2026, 2, 1)).value.interest
    assert_equal BigDecimal("50.00"), split.call(terms: @terms, owed: "10000", payment: "300", on: on, day_count: "thirty_360", period_start: Date.new(2026, 2, 1)).value.interest
    assert split.call(terms: @terms, owed: "10000", payment: "300", on: on, day_count: "actual_365").incomplete?
    assert_equal :period_start_after_payment, split.call(terms: @terms, owed: "10000", payment: "300", on: on, day_count: "actual_365", period_start: on + 1).reason
    assert_equal 31, split.days_30_360(Date.new(2026, 1, 31), Date.new(2026, 3, 1)) # NASD: Jan 31 -> 30
    assert_equal :unknown_day_count, split.call(terms: @terms, owed: "1", payment: "1", day_count: "actual_actual").reason

    rule = rule!(servicing: {"day_count" => "actual_365"})
    loans = LoanPayments.new(@user, today: @today)
    assert_equal @today - 60, loans.period_start(@loan, @today - 1), "no earlier payment: the origination date"
    expected = (BigDecimal(12_000) * BigDecimal("0.06") * 59 / 365).round(2)
    assert_equal expected, loans.scheduled_split(rule, @today - 1).value.interest
  end

  test "partial and principal-only payments" do
    split = Finance::Financing::RepaymentSplit
    partial = split.call(terms: @terms, owed: "12000", payment: "50", interest: "60", fees: "5", payment_type: "partial").value
    assert_equal [BigDecimal(50), BigDecimal(0), BigDecimal(0)], [partial.interest, partial.fees, partial.principal]
    assert_equal BigDecimal(15), partial.unpaid.values.sum
    assert partial.partial?
    assert_equal :parts_exceed_payment, split.call(terms: @terms, owed: "12000", payment: "50", interest: "60").reason
    extra = split.call(terms: @terms, owed: "12000", payment: "1000", payment_type: "principal_only").value
    assert_equal [BigDecimal(0), BigDecimal(1000), BigDecimal(1000), :principal_only], [extra.interest, extra.principal, extra.extra_principal, extra.basis]
    payoff = split.call(terms: @terms, owed: "12000", payment: "12060", on: @today).value
    assert payoff.final_payment

    recorded = Recorder.new(@user).record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today, payment: "1000",
      interest: nil, payment_type: "principal_only", client_key: "extra-1")
    assert_equal "principal_only", recorded.event.changes_data["after"]["basis"]
    assert_equal BigDecimal(11_000), owed
    partial_record = Recorder.new(@user).record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today, payment: "50",
      interest: "60", payment_type: "partial", client_key: "partial-1")
    assert_equal({"interest" => "10.0", "fees" => "0.0", "escrow" => "0.0"}, partial_record.event.changes_data["after"]["unpaid"])
    assert_equal BigDecimal(11_000), owed, "an interest-only partial payment does not touch principal"
  end

  test "earlier full-principal payments are listed with an as-of-date estimate and corrected with confirmation, audit and undo" do
    rule = rule!
    ledger = Finance::Ledger.new(@user)
    # A payment posted by a recurring rule before loan rules were allocated (one full transfer), and a manual one.
    old = ledger.create({kind: "transfer", account_id: @checking.id, to_account_id: @loan.id, amount: "300", booked_on: (@today - 31).iso8601}, loan_payment: "restore",
      actor: "recurring", origin: "recurring", recurring: [rule, @today - 31])
    ledger.create({kind: "transfer", account_id: @checking.id, to_account_id: @loan.id, amount: "300", booked_on: (@today - 10).iso8601}, loan_payment: "restore")
    loans = LoanPayments.new(@user, today: @today)
    candidates = loans.unallocated_payments(loan: @loan)
    assert_equal 2, candidates.size
    older = candidates.last
    assert_equal rule.id, older.recurring_rule_id
    assert_equal BigDecimal(12_000), older.owed_before, "owed as of that payment's date, not today's"
    assert_equal BigDecimal("60.00"), older.estimate

    recorder = Recorder.new(@user)
    assert_raises(Recorder::Invalid) { recorder.split_existing(transaction_id: older.transfer.id, interest: "60", client_key: "fix-1", confirmed: false) }
    done = recorder.split_existing(transaction_id: older.transfer.id, interest: older.estimate, client_key: "fix-1", confirmed: true)
    assert_equal BigDecimal(12_000 - 240 - 300), owed
    assert_equal 1, loans.unallocated_payments(loan: @loan).size
    recorder.undo(done.event.id)
    assert_equal BigDecimal(12_000 - 600), owed
    assert_equal 2, loans.unallocated_payments(loan: @loan).size
    assert_equal old.id, loans.unallocated_payments(loan: @loan).last.transfer.id

    other = create(:onboarded_user)
    assert_empty LoanPayments.new(other).unallocated_payments, "tenant isolation"
    assert_raises(Recorder::Invalid) { Recorder.new(other).split_existing(transaction_id: older.transfer.id, interest: "1", client_key: "x", confirmed: true) }
  end

  test "totals give principal, interest, fees and escrow actually recorded per loan and period, undone ones excluded" do
    recorder = Recorder.new(@user)
    first = recorder.record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today - 5, payment: "345", interest: "60",
      fees: "5", escrow: "40", estimated_interest: "60", client_key: "t-1")
    second = recorder.record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today - 2, payment: "300", interest: "58.80", client_key: "t-2")
    recorder.undo(second.event.id)
    totals = LoanPayments.new(@user).totals(from: @today - 30, to: @today)[@loan.id]
    assert_equal [BigDecimal(240), BigDecimal(60), BigDecimal(5), BigDecimal(40), 1, BigDecimal(60)],
      totals.values_at("principal", "interest", "fees", "escrow", "payments", "estimated_interest")
    assert_empty LoanPayments.new(@user).totals(from: @today - 1, to: @today)
    assert first
  end

  test "the forecast counts a projected loan payment once: recorded repayment parts stay out of the baseline" do
    rule!(servicing: {"fees" => "5", "escrow" => "40"})
    # Ordinary spending so the baseline has history.
    ledger = Finance::Ledger.new(@user)
    ledger.create({kind: "expense", account_id: @checking.id, amount: "90", booked_on: (@today - 40).iso8601, category: "Groceries"})
    baseline = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    Recorder.new(@user).record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today - 20, payment: "345",
      interest: "60", fees: "5", escrow: "40", client_key: "f-1")
    excluded = LoanPayments.new(@user).forecast_exclusion_ids
    assert_equal 4, excluded.size
    after = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    # The repayment moved real cash (the starting balance), but the daily expense average is unchanged.
    assert_equal baseline[:daily_expenses].to_d.round(2), after[:daily_expenses].to_d.round(2) if baseline.key?(:daily_expenses)
    start_drop = baseline[:points].first[:balance].to_d - after[:points].first[:balance].to_d
    end_drop = baseline[:points].last[:balance].to_d - after[:points].last[:balance].to_d
    assert_equal start_drop, end_drop, "the slope is unchanged: no part of the recorded payment is projected again"
  end
end
