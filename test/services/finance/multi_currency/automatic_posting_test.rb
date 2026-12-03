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
end
