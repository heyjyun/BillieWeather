module Finance
  class ReconcileBookJob < ApplicationJob

    def perform(book_id)
      book = Book.find_by(id: book_id, default_book: true, book_type: "business", archived_at: nil)
      Accounting::AutomaticPosting.new(book).reconcile if book
    end
  end
end
