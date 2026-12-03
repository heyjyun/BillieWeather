module Finance
  # Statement imports insert rows in bulk and do not fire individual Transaction callbacks.
  class StatementPostJob < ApplicationJob
    def perform(book_id, statement_id)
      book = Book.find_by(id: book_id, default_book: true, book_type: "business", archived_at: nil)
      return unless book

      service = Accounting::AutomaticPosting.new(book)
      Transaction.where(user_id: book.user_id, statement_id: statement_id).order(:booked_on, :id).pluck(:id).each do |id|
        service.refresh("Finance::Transaction", id)
      end
    end
  end
end
