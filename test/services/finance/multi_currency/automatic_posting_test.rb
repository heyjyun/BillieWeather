require "test_helper"

class FinanceAutomaticPostingTest < ActiveSupport::TestCase
  include ActiveJob::TestHelper

  setup do
    @user = create(:onboarded_user)
    @book = Finance::Book.default_for(@user)
    @book.update!(book_type: "business", base_currency: "USD")
    @bank = @user.finance_bank_accounts.create!(name: "Operating", manual: true, account_type: "checking", currency: "USD")
  end

  test "committed business writes post automatically, retries converge, and edits and deletion reverse" do
    tx = nil
    perform_enqueued_jobs(only: Finance::AccountingPostJob) do
      tx = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: Date.current,
        description: "Materials", amount: -30, source_currency: "USD", kind: "expense", entry_origin: "manual")
    end
    scope = Finance::JournalEntry.where(book_id: @book.id)
    assert_equal 1, scope.count
    assert scope.first.balanced?
    Finance::AccountingPostJob.perform_now(@book.id, [["Finance::Transaction", tx.id]])
    assert_equal 1, scope.count
    perform_enqueued_jobs(only: Finance::AccountingPostJob) { tx.update!(amount: -40) }
    assert_equal 3, scope.count
    active = scope.where(source_type: "Finance::Transaction", status: "posted").sole
    assert_equal [BigDecimal("-40"), BigDecimal("40")], active.lines.pluck(:functional_amount).sort
    perform_enqueued_jobs(only: Finance::AccountingPostJob) { tx.destroy! }
    assert_equal 4, scope.count
    assert scope.all?(&:balanced?)
    assert Finance::Accounting::Reports.trial_balance(@book, as_of: Date.current)[:rows].all? { |row| row[:balance].to_d.zero? }
  end

  test "a written-off invoice recognizes only the unpaid balance on the write-off date" do
    day = Date.current - 10
    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Test")
    invoice = customer.invoices.create!(user: @user, amount: 100, currency: "USD", issued_on: day, due_on: day + 5)
    tx = Finance::Transaction.create!(user: @user, bank_account: @bank, amount: 30, kind: "income", entry_origin: "manual",
      source_currency: "USD", description: "Payment", booked_on: day + 1)
    payment = invoice.record_payment!(amount: 30, received_on: day + 1)
    invoice.write_off!(on: day + 2)
    2.times { Finance::ReconcileBookJob.perform_now(@book.id) }
    scope = Finance::JournalEntry.posted.where(book: @book)
    write_off = scope.find_by!(source_key: "write_off:#{invoice.id}")
    assert_equal day + 2, write_off.recognition_date
    assert_equal 70, write_off.lines.joins(:ledger_account).where(finance_ledger_accounts: {system_key: "bad_debt"}).sum(:functional_amount)
    assert_equal 0, Finance::JournalLine.joins(:ledger_account).where(finance_ledger_accounts: {book_id: @book.id, system_key: "accounts_receivable"}).sum(:functional_amount)
    assert scope.find_by!(source_key: "payment:#{payment.id}").balanced?
    undeposited = Finance::JournalLine.joins(:ledger_account).where(finance_ledger_accounts: {book_id: @book.id, system_key: "undeposited_funds"})
    assert_equal 30, undeposited.sum(:functional_amount)
    payment.update!(ledger_transaction_id: tx.id)
    2.times { Finance::ReconcileBookJob.perform_now(@book.id) }
    assert_equal 0, undeposited.sum(:functional_amount)
    assert scope.where(source_type: payment.class.name, source_id: payment.id, entry_type: "receipt").sole.balanced?
    assert_equal 3, scope.where.not(entry_type: "reversal").count
  end

  test "missing rates retain the active entry until retry can post a balanced replacement" do
    @bank = @user.finance_bank_accounts.create!(name: "EUR operations", manual: true, currency: "EUR", account_type: "checking")
    day = Date.new(2014, 1, 2)
    sheet = Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.8"},
      effective_on: day, provider: "Fixture", fetched_at: day.to_time.utc.iso8601)
    Finance::Fx::Store.new.save(sheet, synchronized_at: Time.current)
    tx = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: day, description: "Materials",
      amount: -30, source_currency: "EUR", kind: "expense", entry_origin: "manual")
    service = Finance::Accounting::AutomaticPosting.new(@book)
    service.refresh(tx.class.name, tx.id)
    original = Finance::JournalEntry.posted.where(book: @book).sole
    day += 14
    tx.update!(booked_on: day)
    service.refresh(tx.class.name, tx.id)
    pending = Finance::PendingAccountingPost.where(book: @book).sole
    assert_equal day, pending.rate_on
    assert_equal "posted", original.reload.status
    assert_equal 1, Finance::JournalEntry.where(book: @book).count
    sheet = Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.8"},
      effective_on: day, provider: "Fixture", fetched_at: day.to_time.utc.iso8601)
    Finance::Fx::Store.new.save(sheet, synchronized_at: Time.current)
    2.times { Finance::PendingAccountingPost.retry_available }
    assert_empty Finance::PendingAccountingPost.where(book: @book)
    assert_equal "reversed", original.reload.status
    assert_equal 3, Finance::JournalEntry.where(book: @book).count
  end

  test "switching to Business queues existing sources once" do
    @book.update!(book_type: "personal")
    Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: Date.current, description: "Existing",
      amount: -15, source_currency: "USD", kind: "expense", entry_origin: "manual")
    @book.update!(book_type: "business")
    @book.update!(book_type: "business")
    assert Finance::JournalEntry.posted.where(book: @book).sole.balanced?
  end
end
