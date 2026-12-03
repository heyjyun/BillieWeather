module Finance
  class AccountingPostJob < ApplicationJob
    queue_as :default
    retry_on ActiveRecord::Deadlocked, wait: :polynomially_longer, attempts: 5

    def perform(book_id, targets)
      book = Book.find_by(id: book_id, default_book: true, book_type: "business", archived_at: nil)
      return unless book

      service = Accounting::AutomaticPosting.new(book)
      targets.each { |type, id| service.refresh(type, id) }
    end
  end
end
