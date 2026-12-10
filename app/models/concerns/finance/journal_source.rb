module Finance
  module JournalSource
    extend ActiveSupport::Concern

    included do
      after_commit :schedule_accounting_post
    end

    private

    def schedule_accounting_post
      book = Finance::Book.find_by(user_id: user_id, default_book: true, book_type: "business", archived_at: nil)
      return unless book

      targets = [[self.class.name, id]]
      if is_a?(Finance::ReceivablePayment)
        [ledger_transaction_id, *Array(previous_changes["ledger_transaction_id"])].compact.each do |transaction_id|
          targets << ["Finance::Transaction", transaction_id]
        end
      elsif is_a?(Finance::Settlement)
        targets << ["Finance::Transaction", source_transaction_id] if source_transaction_id
        allocations.pluck(:transaction_id).each { |transaction_id| targets << ["Finance::Transaction", transaction_id] } unless destroyed?
      end
      Finance::AccountingPostJob.perform_later(book.id, targets.uniq)
    rescue StandardError, NotImplementedError => error
      # Some deployments run jobs inline. The source write is already committed and retrying it
      # could duplicate a payment. A book-scoped reconciliation can replay this journal work.
      # NotImplementedError (a ScriptError) is what the :inline adapter raises when the job's
      # `retry_on ... wait:` tries to schedule a delayed retry, e.g. after a deadlock.
      Rails.logger.error("Accounting post requires reconciliation for #{self.class.name} #{id}: #{error.class}")
    end
  end
end
