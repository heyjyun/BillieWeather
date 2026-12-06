require "test_helper"

# Finance::OverviewData#balances computes every snapshot account's balance in one grouped query. It
# must equal BankAccount#balance(as_of: today) for each account: postings before the opening date,
# after today, in another currency, deleted, or on another person's account never count.
class FinanceOverviewSnapshotBalancesTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @profile = Finance::Profile.create!(user: @user, currency: "USD")
    @today = @user.finance_today
  end

  def account(name, opening, opening_on, user: @user, **attrs)
    Finance::BankAccount.create!({user: user, manual: true, name: name, account_type: "checking", currency: "USD",
                                  opening_balance: opening, opening_balance_on: opening_on, balance_snapshot: true}.merge(attrs))
  end

  def entry(kind, amount, account, booked_on, user: @user)
    Finance::Ledger.new(user).create(kind: kind, amount: amount, account_id: account.id, booked_on: booked_on, description: "#{kind} #{amount}")
  end

  test "each snapshot account's overview balance equals its own balance" do
    checking = account("Checking", 1000, @today - 30)
    savings = account("Savings", 250, @today - 5)
    pending = account("Pending", 0, @today - 5, balance_pending: true)
    plain = Finance::BankAccount.create!(user: @user, manual: true, name: "Plain", account_type: "checking", currency: "USD", opening_balance: 10)
    entry("income", "300", checking, @today - 40) # before the opening date
    entry("income", "200", checking, @today - 10)
    entry("expense", "75.25", checking, @today)
    entry("expense", "20", checking, @today + 3) # after today
    entry("income", "40", savings, @today - 2)
    entry("expense", "5", savings, @today - 6) # before the opening date
    entry("income", "99", pending, @today - 1)
    entry("income", "7", plain, @today - 1)
    entry("expense", "11", savings, @today - 1)
    Finance::Transaction.where(bank_account_id: savings.id, booked_on: @today - 1).update_all(deleted_at: Time.current)

    stranger = create(:user)
    theirs = account("Theirs", 5, @today - 30, user: stranger)
    entry("income", "500", theirs, @today - 1, user: stranger)

    accounts = @user.finance_bank_accounts.order(:id).to_a
    overview = Finance::OverviewData.new(user: @user, profile: @profile, accounts: accounts, account: nil, currency: "USD", period: nil, today: @today)
    amounts = overview.balances.to_h { |row| [row[:account].id, row[:amount]] }

    [checking, savings, pending].each { |a| assert_equal [a.reload.balance(as_of: @today)], [amounts[a.id]], a.name }
    assert_equal BigDecimal("1124.75"), amounts[checking.id]
    assert_equal BigDecimal(290), amounts[savings.id]
    assert_nil amounts[pending.id]
    assert_equal BigDecimal(17), amounts[plain.id]
  end
end
