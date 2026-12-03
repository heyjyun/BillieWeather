module Finance
  class PendingAccountingPost < ActiveRecord::Base
    self.table_name = "finance_pending_accounting_posts"

    belongs_to :book

    def self.retry_available
      includes(:book).find_each do |pending|
        book = pending.book
        next unless book.default_book? && book.book_type == "business" && book.archived_at.nil?
        Accounting::AutomaticPosting.new(book).refresh(pending.source_type, pending.source_id)
      end
    end
  end
end
