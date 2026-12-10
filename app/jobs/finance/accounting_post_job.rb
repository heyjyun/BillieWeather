module Finance
  # Posts what the outbox of one Business book asks for (Accounting::Outbox#drain). Enqueued after the commit of
  # every write that left a marker; the markers, not this job, are the durable record, so a job that is lost,
  # refused or interrupted costs nothing but time: the next drain or the sweep does the work.
  #
  # No `retry_on ... wait:`: under the :inline adapter a delayed retry raises NotImplementedError out of the
  # writer's request (A03-A15-01). Deadlocks are retried inside the drain; what still fails stays in the outbox.
  class AccountingPostJob < ApplicationJob
    queue_as :default

    # `targets` ([[source type, id], ...]) is the payload of jobs enqueued before the outbox existed.
    def perform(book_id, targets = nil)
      book = Book.find_by(id: book_id, default_book: true, book_type: "business", archived_at: nil)
      return unless book

      Accounting::Outbox.mark_sources(book.user_id, targets) if targets.present?
      Accounting::Outbox.drain(book)
    end
  end
end
