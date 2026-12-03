require "test_helper"

# Finance::Financing::RepaymentRecorder: principal / interest / fee split written through Finance::Ledger.
# Synthetic data only.
class Finance::Financing::RepaymentRecorderTest < ActiveSupport::TestCase
  Recorder = Finance::Financing::RepaymentRecorder

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @today = @user.finance_today
    @checking = checking(@user)
    @loan = loan(@user)
    Finance::LoanTerms.create!(user: @user, bank_account: @loan, contractual_rate: 6, payment_frequency: "monthly", scheduled_payment: "1199.10", status: "active")
  end

  def checking(user)
    user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD",
      opening_balance: 5000, opening_balance_on: user.finance_today - 10)
  end

  def loan(user, owed: 200_000)
    user.finance_bank_accounts.create!(manual: true, name: "Synthetic mortgage", account_type: "loan", account_subtype: "mortgage",
      currency: "USD", opening_balance: -owed, opening_balance_on: user.finance_today - 10)
  end

  def balance(account) = Finance::BankAccount.balances_for(@user)[account.id]

  def record(**overrides)
    Recorder.new(@user).record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today, payment: "1199.10",
      interest: "1000.00", estimated_interest: "1000.00", client_key: "k-1", **overrides)
  end

  test "principal is a transfer that reduces the liability; interest is an expense, not a transfer" do
    result = record(fees: "5")
    refute result.replayed
    entries = Finance::Transaction.where(user_id: @user.id, id: result.entry_ids).to_a
    transfer = entries.find { |e| e.kind == "card_payment" }
    interest = entries.find { |e| e.kind == "expense" && e.category == "Interest charges" }
    fee = entries.find { |e| e.kind == "expense" && e.category == "Bank fees" }
    assert_equal BigDecimal("-194.10"), transfer.amount
    assert_equal BigDecimal("-1000.00"), interest.amount
    assert_equal BigDecimal("-5.00"), fee.amount
    assert_equal BigDecimal("-199805.90"), balance(@loan) # owed 200,000 - principal 194.10
    assert_equal BigDecimal("3800.90"), balance(@checking) # 5,000 - 1,199.10
    assert_equal 0, Finance::Transaction.where(user_id: @user.id, bank_account_id: @loan.id, kind: "expense").count
    # One shared batch: every ledger audit event and the LoanRepayment summary.
    assert_equal [result.batch_id], Finance::AuditEvent.where(user_id: @user.id, subject_type: "Transaction", action: "create").distinct.pluck(:batch_id)
    event = result.event
    assert_equal "LoanRepayment", event.subject_type
    assert_equal "schedule", event.changes_data.dig("after", "basis")
    assert_equal "194.1", event.changes_data.dig("after", "principal")
  end

  test "a changed interest is recorded as stated" do
    result = record(interest: "990.12")
    assert_equal "stated", result.event.changes_data.dig("after", "basis")
  end

  test "blank interest is refused, never posted as zero" do
    error = assert_raises(Recorder::Invalid) { record(interest: "") }
    assert_equal ["interest_required"], error.codes
    assert_equal 0, Finance::Transaction.where(user_id: @user.id).count
  end

  test "defer, allocate and retry book cash once and reduce only principal" do
    recorder = Recorder.new(@user)
    deferred = recorder.defer(loan_account_id: @loan.id, from_account_id: @checking.id,
      booked_on: @today, payment: "850", client_key: "pending-1")
    assert_equal 4150.to_d, balance(@checking)
    assert_equal(-200_000.to_d, balance(@loan))
    allocation = {event_id: deferred.event.id, interest: "50", confirmed: true, client_key: "allocation-1"}
    posted = recorder.allocate_deferred(**allocation)
    again = recorder.allocate_deferred(**allocation)
    assert_equal posted.event.id, again.event.id
    assert_equal 4150.to_d, balance(@checking)
    assert_equal(-199_200.to_d, balance(@loan))
    assert_empty recorder.pending(loan: @loan)
    recorder.undo(posted.event.id)
    assert_equal 4150.to_d, balance(@checking)
    assert_equal(-200_000.to_d, balance(@loan))
    assert_equal [deferred.event.id], recorder.pending(loan: @loan).map(&:id)
  end

  test "idempotent on the client key" do
    first = record
    second = record
    assert second.replayed
    assert_equal first.event.id, second.event.id
    assert_equal 3, Finance::Transaction.where(user_id: @user.id).count # two transfer legs + one interest expense
    third = record(client_key: "k-2")
    refute third.replayed
    assert_equal 6, Finance::Transaction.where(user_id: @user.id).count
  end

  test "atomic: a failure after the principal transfer leaves nothing behind" do
    failing = Class.new(Finance::Ledger) do
      def create(params = {}, **options)
        raise Finance::Ledger::Invalid, "boom" if params[:kind] == "expense"
        super
      end
    end
    assert_raises(Finance::Ledger::Invalid) do
      Recorder.new(@user, ledger: failing.new(@user)).record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today,
        payment: "1199.10", interest: "1000", client_key: "atomic")
    end
    assert_equal 0, Finance::Transaction.where(user_id: @user.id).count
    assert_equal 0, Finance::AuditEvent.where(user_id: @user.id, subject_type: %w[Transaction LoanRepayment]).count
    assert_equal BigDecimal(-200_000), balance(@loan)
  end

  test "tenant isolation: another person's loan or paying account and non-liability loans are refused" do
    other = create(:onboarded_user)
    foreign_loan = loan(other)
    foreign_checking = checking(other)
    assert_equal ["loan_invalid"], assert_raises(Recorder::Invalid) { record(loan_account_id: foreign_loan.id) }.codes
    assert_equal ["from_account_invalid"], assert_raises(Recorder::Invalid) { record(from_account_id: foreign_checking.id, client_key: "x2") }.codes
    assert_equal ["loan_invalid"], assert_raises(Recorder::Invalid) { record(loan_account_id: @checking.id, from_account_id: @loan.id, client_key: "x3") }.codes
    assert_equal 0, Finance::Transaction.count
  end

  test "refuses an overpayment and parts above the payment" do
    assert_equal ["parts_exceed_payment"], assert_raises(Recorder::Invalid) { record(payment: "500") }.codes
    small = loan(@user, owed: 100)
    assert_equal ["payment_exceeds_balance"], assert_raises(Recorder::Invalid) { record(loan_account_id: small.id, payment: "500", interest: "1", client_key: "o") }.codes
  end

  test "split an existing full-payment transfer, keep its date and account, then undo" do
    ledger = Finance::Ledger.new(@user)
    paid_on = @today - 3
    transfer = ledger.create(loan_payment: "restore", kind: "transfer", account_id: @checking.id, to_account_id: @loan.id, amount: "1199.10", booked_on: paid_on.iso8601)
    recorder = Recorder.new(@user)
    assert_equal [transfer.id], recorder.splittable_transfers(@loan).map { |from, _| from.id }

    assert_equal ["confirm_required"], assert_raises(Recorder::Invalid) { recorder.split_existing(transaction_id: transfer.id, interest: "1000", client_key: "s", confirmed: false) }.codes
    result = recorder.split_existing(transaction_id: transfer.id, interest: "1000", client_key: "s", confirmed: true)
    transfer.reload
    assert_equal BigDecimal("-199.10"), transfer.amount
    assert_equal paid_on, transfer.booked_on
    interest = Finance::Transaction.find(result.entry_ids.last)
    assert_equal ["expense", BigDecimal("-1000"), paid_on, @checking.id], [interest.kind, interest.amount, interest.booked_on, interest.bank_account_id]
    assert_equal BigDecimal("-199800.90"), balance(@loan)
    assert_equal BigDecimal("3800.90"), balance(@checking) # unchanged cash: same money, now split
    assert_empty recorder.splittable_transfers(@loan)
    assert_equal ["already_split"], assert_raises(Recorder::Invalid) { recorder.split_existing(transaction_id: transfer.id, interest: "1", client_key: "s2", confirmed: true) }.codes

    recorder.undo(result.event.id)
    assert_equal BigDecimal("-1199.10"), transfer.reload.amount
    assert interest.reload.deleted_at
    assert_equal BigDecimal("-198800.90"), balance(@loan)
    assert_equal ["already_undone"], assert_raises(Recorder::Invalid) { recorder.undo(result.event.id) }.codes
    assert recorder.history(@loan).first[:undone]
  end

  test "undo of a recorded repayment trashes its entries; refused when they changed since" do
    recorder = Recorder.new(@user)
    result = record
    recorder.undo(result.event.id)
    assert_equal BigDecimal(-200_000), balance(@loan)
    assert_equal 0, Finance::Transaction.live.where(user_id: @user.id).count

    changed = record(client_key: "k-changed")
    interest = Finance::Transaction.where(id: changed.entry_ids).find_by(kind: "expense")
    Finance::Ledger.new(@user).update(interest, amount: "999")
    assert_equal ["changed_since"], assert_raises(Recorder::Invalid) { recorder.undo(changed.event.id) }.codes
  end

  test "another person cannot undo or split" do
    result = record
    other = create(:onboarded_user)
    assert_equal ["not_found"], assert_raises(Recorder::Invalid) { Recorder.new(other).undo(result.event.id) }.codes
    transfer_id = result.entry_ids.first
    assert_equal ["transfer_invalid"], assert_raises(Recorder::Invalid) { Recorder.new(other).split_existing(transaction_id: transfer_id, interest: "1", client_key: "z", confirmed: true) }.codes
  end

  test "simulations never touch the ledger" do
    Finance::FinancingScenario.create!(user: @user, name: "What if", tool: "calculator", inputs: {"principal" => "1000"}, bank_account_id: @loan.id)
    assert_equal 0, Finance::Transaction.where(user_id: @user.id).count
    assert_equal BigDecimal(-200_000), balance(@loan)
  end
end
