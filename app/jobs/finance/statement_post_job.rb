module Finance
  # Kept for jobs enqueued before the outbox existed: statement imports now leave their markers themselves
  # (Transaction.insert_all! is tracked by Finance::JournalSource).
  class StatementPostJob < ApplicationJob
    def perform(book_id, statement_id)
      book = Book.find_by(id: book_id, default_book: true, book_type: "business", archived_at: nil)
      return unless book

      Accounting::Outbox.mark(Transaction, Transaction.where(user_id: book.user_id, statement_id: statement_id))
      Accounting::Outbox.drain(book)
    end
  end
end
