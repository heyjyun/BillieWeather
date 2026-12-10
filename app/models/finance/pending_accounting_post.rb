module Finance
  class PendingAccountingPost < ActiveRecord::Base
    self.table_name = "finance_pending_accounting_posts"

    belongs_to :book

    def self.retry_available
      includes(:book).find_each do |pending|
        book = pending.book
        next unless book.default_book? && book.book_type == "business" && book.archived_at.nil?
        # A source that cannot be posted for another reason than its rate becomes an outbox marker (visible in
        # `rake finance:accounting:status`, retried by the sweep) and never stops the other pending posts.
        Accounting::Outbox.mark_sources(book.user_id, [[pending.source_type, pending.source_id]])
        Accounting::Outbox.drain(book)
      end
    end
  end
end
