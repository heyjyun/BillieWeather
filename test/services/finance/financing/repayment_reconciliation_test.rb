require "test_helper"

# Finance::Financing::RepaymentReconciliation: a split repayment (principal transfer + interest / escrow expenses) and the
# one imported bank row showing the whole payment are settled together, so the paying account loses the money once.
# Confirmation required, exact amounts only, reversible, and undo of a reconciled repayment is refused. Synthetic data.
class Finance::Financing::RepaymentReconciliationTest < ActiveSupport::TestCase
  Recon = Finance::Financing::RepaymentReconciliation
  Recorder = Finance::Financing::RepaymentRecorder

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @today = @user.finance_today
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD",
      opening_balance: 10_000, opening_balance_on: @today - 60)
    @loan = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic mortgage", account_type: "loan", currency: "USD",
      opening_balance: -100_000, opening_balance_on: @today - 60)
    Finance::LoanTerms.create!(user: @user, bank_account: @loan, contractual_rate: 6, payment_frequency: "monthly", scheduled_payment: "1000", status: "active")
    @recorded = Recorder.new(@user).record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today - 3, payment: "1250",
      interest: "500", escrow: "250", client_key: "rc-1")
    statement = Finance::Statement.create!(user: @user, filename: "synthetic.csv", currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1, bank_account: @checking)
    @row = Finance::Transaction.create!(user: @user, statement: statement, bank_account: @checking, booked_on: @today - 2, description: "MORTGAGE PMT",
      original_description: "MORTGAGE PMT", amount: BigDecimal("-1250"), kind: "expense", category: "Uncategorized", entry_origin: "import", category_source: "auto")
  end

  def checking_balance = Finance::BankAccount.balances_for(@user)[@checking.id].to_d
  def owed = -Finance::BankAccount.balances_for(@user)[@loan.id].to_d

  test "the bank row is offered, reconciled after confirmation (counted once), reversed, and blocks undo while reconciled" do
    before = checking_balance
    assert_equal BigDecimal(10_000 - 1250 - 1250), before, "before reconciliation the payment is in the ledger twice"
    candidate = Recon.new(@user).candidates(@loan).sole
    assert_equal @row.id, candidate.row.id
    assert_raises(Recorder::Invalid) { Recon.new(@user).reconcile!(event_id: @recorded.event.id, row_id: @row.id, confirmed: false) }

    Recon.new(@user).reconcile!(event_id: @recorded.event.id, row_id: @row.id, confirmed: true)
    assert_equal BigDecimal(10_000 - 1250), checking_balance, "counted once"
    assert_equal BigDecimal(99_500), owed, "the split (principal 500) is kept"
    assert_equal @recorded.entry_ids.size, Finance::SettlementAllocation.where(transaction_id: @recorded.entry_ids).count
    assert_empty Recon.new(@user).candidates(@loan)
    assert_equal "reconciled", assert_raises(Recorder::Invalid) { Recorder.new(@user).undo(@recorded.event.id) }.codes.first

    Recon.new(@user).unreconcile!(event_id: @recorded.event.id)
    assert_equal before, checking_balance
    assert_nil @row.reload.settled_into_id
    Recorder.new(@user).undo(@recorded.event.id)
    assert_equal BigDecimal(100_000), owed
  end

  test "a different amount or another person's row is never matched" do
    @row.update_columns(amount: BigDecimal("-1249.99"))
    assert_empty Recon.new(@user).candidates(@loan)
    assert_raises(Recorder::Invalid) { Recon.new(@user).reconcile!(event_id: @recorded.event.id, row_id: @row.id, confirmed: true) }
    other = create(:onboarded_user)
    assert_raises(Recorder::Invalid) { Recon.new(other).reconcile!(event_id: @recorded.event.id, row_id: @row.id, confirmed: true) }
  end
end
