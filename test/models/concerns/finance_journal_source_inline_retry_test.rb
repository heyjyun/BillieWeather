require "test_helper"

# Production runs Active Job with the :inline adapter. AccountingPostJob declares
# `retry_on ActiveRecord::Deadlocked, wait: ...`; under :inline the retry calls enqueue_at, which raises
# NotImplementedError (a ScriptError). It must not escape the after_commit callback of a source row that is
# already committed (project-wide audit A03-A15-01).
class FinanceJournalSourceInlineRetryTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @book = Finance::Book.default_for(@user)
    @book.update!(book_type: "business", base_currency: "USD")
    @bank = @user.finance_bank_accounts.create!(name: "Operating", manual: true, account_type: "checking", currency: "USD")
    @previous_adapter = Finance::AccountingPostJob.queue_adapter
    Finance::AccountingPostJob.queue_adapter = ActiveJob::QueueAdapters::InlineAdapter.new
  end

  teardown { Finance::AccountingPostJob.queue_adapter = @previous_adapter }

  test "a deadlock during the inline accounting post leaves the committed write intact and raises nothing" do
    deadlocking = Object.new
    def deadlocking.refresh(*) = raise(ActiveRecord::Deadlocked, "simulated deadlock")

    tx = nil
    Finance::Accounting::AutomaticPosting.stub(:new, deadlocking) do
      tx = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: Date.current,
        description: "Materials", amount: -30, source_currency: "USD", kind: "expense", entry_origin: "manual")
    end

    assert Finance::Transaction.exists?(tx.id), "the source write must stay committed"
    assert_equal 0, Finance::JournalEntry.where(book_id: @book.id).count
  end
end
