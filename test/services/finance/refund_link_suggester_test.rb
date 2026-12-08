require "test_helper"

# SEM-7 (ADR-009 OD-S3): reimbursement suggestions and the person-confirmed, undoable link. Synthetic data only.
class RefundLinkSuggesterTest < ActiveSupport::TestCase
  Suggester = Finance::RefundLinkSuggester

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @today = @user.finance_today
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Checking", account_type: "checking", currency: "USD", opening_balance: 1000, opening_balance_on: @today - 200)
    @card = @user.finance_bank_accounts.create!(manual: true, name: "Card", account_type: "credit_card", currency: "USD", opening_balance: 0, opening_balance_on: @today - 200)
    @suggester = Suggester.new(@user)
  end

  def statement_for(user, account) = ((@statements ||= {})[[user.id, account.id]] ||= Finance::Statement.create!(user: user, bank_account: account, filename: "s.csv", currency: account.currency, sha256: SecureRandom.hex(32), transaction_count: 1))

  def entry(user: @user, account: @checking, amount:, kind: nil, days_ago: 0, description: "ENTRY", category: "Uncategorized", origin: "import")
    Finance::Transaction.create!(user: user, bank_account: (acc = user == @user ? account : user.finance_bank_accounts.first), statement: statement_for(user, acc), entry_origin: origin,
      kind: kind || (amount.negative? ? "expense" : "income"), booked_on: @today - days_ago, original_description: description, description: description, amount: amount, category: category)
  end

  def restoring_snapshot(record) = record.reload.attributes.slice("kind", "category", "category_source", "user_locked_fields", "merchant_id", "project_id")

  test "candidates are earlier expenses with room, best match first, capped" do
    hotel = entry(amount: -200, days_ago: 10, description: "HILTON HOTEL CHICAGO", category: "Travel", account: @card)
    entry(amount: -50, days_ago: 10, description: "LUNCH")
    entry(amount: -200, days_ago: 150, description: "OLD HOTEL")
    entry(amount: -200, days_ago: -3, description: "FUTURE")
    reimbursement = entry(amount: 200, description: "EXPENSIFY REIMB HILTON")
    found = @suggester.candidates(reimbursement)
    assert_equal [hotel.id], found.map { |c| c.expense.id }
    assert_equal BigDecimal(200), found.first.remaining
    assert_empty @suggester.candidates(entry(amount: -5))
  end

  test "confirm nets the expense, locks the row and undo restores it exactly" do
    hotel = entry(amount: -200, days_ago: 10, description: "HILTON HOTEL", category: "Travel")
    reimbursement = entry(amount: 150, description: "EXPENSIFY REIMB")
    before = restoring_snapshot(reimbursement)
    link = @suggester.confirm!(entry_id: reimbursement.id, expense_id: hotel.id)
    assert_equal "confirmed", link.status
    reimbursement.reload
    assert_equal ["refund", "Travel"], [reimbursement.kind, reimbursement.category]
    assert_equal %w[category kind], reimbursement.user_locked_fields.sort
    assert_equal BigDecimal(50), Finance::Domain.refundable(hotel.amount, [150])
    assert_equal 1, Finance::AuditEvent.where(user_id: @user.id, action: "link").count
    assert_empty @suggester.candidates(reimbursement), "a linked row is not offered again"

    @suggester.unlink!(entry_id: reimbursement.id)
    assert_equal before, restoring_snapshot(reimbursement)
    assert_equal 0, Finance::TransactionLink.where(user_id: @user.id, link_type: "refund_of").count
    assert_equal 1, Finance::AuditEvent.where(user_id: @user.id, action: "unlink").count
  end

  test "many reimbursements may repay one expense within its amount, and no more" do
    hotel = entry(amount: -200, days_ago: 10, description: "HILTON HOTEL", category: "Travel")
    first = entry(amount: 120, description: "REIMB ONE")
    second = entry(amount: 80, description: "REIMB TWO")
    third = entry(amount: 1, description: "REIMB THREE")
    @suggester.confirm!(entry_id: first.id, expense_id: hotel.id)
    @suggester.confirm!(entry_id: second.id, expense_id: hotel.id)
    assert_raises(Suggester::Invalid) { @suggester.confirm!(entry_id: third.id, expense_id: hotel.id) }
    assert_equal "income", third.reload.kind
  end

  test "locked rows, other people's rows and manual refusals" do
    hotel = entry(amount: -200, days_ago: 10, category: "Travel")
    locked = entry(amount: 50)
    locked.update_columns(user_locked_fields: ["category"])
    assert_raises(Suggester::Invalid) { @suggester.confirm!(entry_id: locked.id, expense_id: hotel.id) }
    other = create(:onboarded_user)
    other_account = other.finance_bank_accounts.create!(manual: true, name: "Theirs", account_type: "checking", currency: "USD", opening_balance: 0, opening_balance_on: @today - 5)
    theirs = Finance::Transaction.create!(user: other, bank_account: other_account, statement: statement_for(other, other_account), entry_origin: "import", kind: "income", booked_on: @today, original_description: "X", description: "X", amount: 50)
    assert_raises(Suggester::Invalid) { @suggester.confirm!(entry_id: theirs.id, expense_id: hotel.id) }
    assert_raises(Suggester::Invalid) { Suggester.new(other).confirm!(entry_id: entry(amount: 10).id, expense_id: hotel.id) }
    assert_empty Suggester.new(other).candidates(entry(amount: 10))
  end

  test "a rejected pair is not offered again; unlink is refused after the row changed" do
    hotel = entry(amount: -200, days_ago: 10, description: "HILTON HOTEL", category: "Travel")
    reimbursement = entry(amount: 100, description: "REIMB")
    @suggester.reject!(entry_id: reimbursement.id, expense_id: hotel.id)
    assert_empty @suggester.candidates(reimbursement)
    Finance::TransactionLink.where(user_id: @user.id, status: "rejected").destroy_all
    @suggester.confirm!(entry_id: reimbursement.id, expense_id: hotel.id)
    reimbursement.update_columns(category: "Shopping")
    assert_raises(Suggester::Invalid) { @suggester.unlink!(entry_id: reimbursement.id) }
  end

  test "a stale reject after a confirm changes nothing and is refused" do
    hotel = entry(amount: -200, days_ago: 10, description: "HILTON HOTEL", category: "Travel")
    reimbursement = entry(amount: 100, description: "REIMB")
    link = @suggester.confirm!(entry_id: reimbursement.id, expense_id: hotel.id)
    events = Finance::AuditEvent.count
    error = assert_raises(Suggester::Invalid) { @suggester.reject!(entry_id: reimbursement.id, expense_id: hotel.id) }
    assert_equal "already_linked", error.message
    assert_equal "confirmed", link.reload.status
    assert_equal events, Finance::AuditEvent.count
    other = entry(amount: -300, days_ago: 5, description: "OTHER", category: "Travel")
    assert_raises(Suggester::Invalid) { @suggester.reject!(entry_id: reimbursement.id, expense_id: other.id) }
    assert_equal 1, Finance::TransactionLink.where(user_id: @user.id, link_type: "refund_of").count
  end

  test "reject is audited and a rejected pair can still be confirmed later" do
    hotel = entry(amount: -200, days_ago: 10, description: "HILTON HOTEL", category: "Travel")
    reimbursement = entry(amount: 100, description: "REIMB")
    @suggester.reject!(entry_id: reimbursement.id, expense_id: hotel.id)
    assert_equal 1, Finance::AuditEvent.where(user_id: @user.id, subject_type: "TransactionLink").count
    assert_empty @suggester.candidates(reimbursement)
    link = @suggester.confirm!(entry_id: reimbursement.id, expense_id: hotel.id)
    assert_equal "confirmed", link.status
    assert_equal 1, Finance::TransactionLink.where(user_id: @user.id, link_type: "refund_of").count
    assert_equal "refund", reimbursement.reload.kind
  end

  test "amounts in another currency are never candidates and cannot be linked" do
    eur = @user.finance_bank_accounts.create!(manual: true, name: "Euro card", account_type: "credit_card", currency: "EUR", opening_balance: 0, opening_balance_on: @today - 200)
    euro_expense = entry(amount: -100, days_ago: 3, description: "HOTEL PARIS", category: "Travel", account: eur)
    reimbursement = entry(amount: 100, description: "REIMB")
    assert_empty @suggester.candidates(reimbursement)
    error = assert_raises(Suggester::Invalid) { @suggester.confirm!(entry_id: reimbursement.id, expense_id: euro_expense.id) }
    assert_equal "currency_mismatch", error.message
    assert_equal "income", reimbursement.reload.kind
  end

  test "the cap still holds after a reject attempt" do
    hotel = entry(amount: -100, days_ago: 10, description: "HILTON HOTEL", category: "Travel")
    first = entry(amount: 100, description: "REIMB ONE")
    second = entry(amount: 10, description: "REIMB TWO")
    @suggester.confirm!(entry_id: first.id, expense_id: hotel.id)
    assert_raises(Suggester::Invalid) { @suggester.reject!(entry_id: first.id, expense_id: hotel.id) }
    assert_raises(Suggester::Invalid) { @suggester.confirm!(entry_id: second.id, expense_id: hotel.id) }
    assert_equal "income", second.reload.kind
  end
end
