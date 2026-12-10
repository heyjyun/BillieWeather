module Finance
  # Compares every source of a Business book with its journal. The request is a durable outbox marker, so an
  # interrupted reconciliation is taken up again by the next drain or sweep.
  class ReconcileBookJob < ApplicationJob
    def perform(book_id)
      book = Book.find_by(id: book_id, default_book: true, book_type: "business", archived_at: nil)
      return unless book

      # The marker schedules the drain through Outbox.deliver, which never raises into the caller: callers enqueue
      # this job after their commit, and under the :inline adapter an error here would fail their request.
      Accounting::Outbox.mark_book(book.user_id)
    end
  end
end
