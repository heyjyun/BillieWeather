require "test_helper"

class SemanticQueueTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @account = @user.finance_bank_accounts.create!(manual: true, name: "Checking", account_type: "checking", currency: "USD", opening_balance: 0, opening_balance_on: @user.finance_today - 30)
  end

  def statement_for(user, account) = ((@statements ||= {})[[user.id, account.id]] ||= Finance::Statement.create!(user: user, bank_account: account, filename: "s.csv", currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1))

  def entry(description, amount, **extra)
    Finance::Transaction.create!({user: @user, bank_account: @account, statement: statement_for(@user, @account), entry_origin: "import", kind: amount.negative? ? "expense" : "income", booked_on: @user.finance_today,
      original_description: description, description: description, amount: amount}.merge(extra))
  end

  test "lists rows with their reasons, never locked or excluded rows, and writes nothing" do
    listed = entry("IRS TREAS 310 TAX REF", 100)
    locked = entry("IRS TREAS 310 TAX REF", 100)
    locked.update_columns(user_locked_fields: ["kind"])
    entry("IRS TREAS 310 TAX REF", 100, excluded: true)
    entry("STARBUCKS", -5)
    before = [Finance::Transaction.count, Finance::AuditEvent.count, Finance::TransactionLink.count]
    rows = Finance::SemanticQueue.call(@user)
    assert_equal [[listed.id, ["tax_refund_as_income"]]], rows.map { |row| [row.entry.id, row.reasons] }
    assert_equal before, [Finance::Transaction.count, Finance::AuditEvent.count, Finance::TransactionLink.count]
  end

  test "a confirmed link settles the row" do
    refund = entry("EXPENSIFY REIMB", 85)
    expense = entry("HOTEL", -85)
    Finance::TransactionLink.create!(user: @user, link_type: "refund_of", from_transaction: refund, to_transaction: expense, amount: 85, status: "confirmed", decided_by: "user")
    assert_empty Finance::SemanticQueue.call(@user)
  end
end
