require "test_helper"
require "digest"

# Finance::BalanceSync.reconciliation_evidence compares each account's latest statement balance with
# the ledger balance on that statement's date. The ledger balances now come from one grouped query;
# they must be exactly BankAccount#balance(as_of:) for every account, at that account's own date.
class FinanceReconciliationEvidenceBatchTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, currency: "USD")
    @today = @user.finance_today
  end

  def account(name, **attrs)
    Finance::BankAccount.create!({user: @user, manual: true, name: name, account_type: "checking", currency: "USD", opening_balance: 100}.merge(attrs))
  end

  def statement(account, balance, on)
    Finance::Statement.create!(user: @user, bank_account: account, filename: "#{account.name}-#{on}.csv", currency: "USD",
      sha256: Digest::SHA256.hexdigest("#{account.id}-#{on}"), transaction_count: 1, closing_balance: balance, closing_balance_on: on)
  end

  def entry(kind, amount, account, booked_on)
    Finance::Ledger.new(@user).create(kind: kind, amount: amount, account_id: account.id, booked_on: booked_on, description: "#{kind} #{amount}")
  end

  test "evidence is exactly the accounts whose own balance on their statement date differs" do
    matches = account("Matches")
    differs = account("Differs")
    snapshot = account("Snapshot", balance_snapshot: true, opening_balance: 50, opening_balance_on: @today - 20)
    pending = account("Pending", balance_pending: true)
    entry("income", "40", matches, @today - 15)
    entry("income", "999", matches, @today - 2) # after its statement date
    entry("income", "25", differs, @today - 9)
    entry("income", "30", snapshot, @today - 25) # before the opening date
    entry("expense", "10", snapshot, @today - 12)
    statement(matches, "140.00", @today - 10)
    statement(differs, "100.00", @today - 5)
    statement(snapshot, "40.00", @today - 8)
    statement(pending, "100.00", @today - 5)

    summary = Finance::BalanceSync.summary(user: @user)
    expected = summary[:accounts].select do |row|
      a = row[:account]
      row[:status] == "known" && !a.archived? && (!a.balance_snapshot? || a.opening_balance_on <= row[:as_of]) &&
        (!a.currency || a.currency == row[:statement].currency) && a.balance(as_of: row[:as_of]) != row[:balance]
    end.map { |row| row[:account].id }

    evidence = Finance::BalanceSync.reconciliation_evidence(@user)
    assert_equal expected.sort, evidence.keys.sort
    assert_equal [differs.id, pending.id].sort, evidence.keys.sort
    assert_equal evidence.keys.sort, Finance::BalanceSync.reconciliation_evidence(@user, summary: summary).keys.sort
  end
end
