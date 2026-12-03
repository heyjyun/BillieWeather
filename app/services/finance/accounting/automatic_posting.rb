module Finance
  module Accounting
    # Re-read committed source facts at execution time. Duplicate and out-of-order jobs converge
    # on the same immutable entry. Corrections reverse the old entry under the same book lock.
    class AutomaticPosting
      SOURCES = {
        "Finance::Transaction" => [Transaction, :post_transaction],
        "Finance::BankAccount" => [BankAccount, :post_opening_balance],
        "Finance::TransactionLink" => [TransactionLink, :post_link],
        "Finance::Settlement" => [Settlement, :post_settlement],
        "Finance::ReceivableInvoice" => [ReceivableInvoice, :post_invoice],
        "Finance::ReceivablePayment" => [ReceivablePayment, :post_payment]
      }.freeze

      def initialize(book)
        @book = book
        @poster = Poster.new(book)
      end

      def refresh(type, id)
        @book.with_lock do
          sync(type, id)
          if type == "Finance::Transaction"
            links = TransactionLink.where(user_id: @book.user_id)
            links.where(from_transaction_id: id).or(links.where(to_transaction_id: id)).pluck(:id).each { |key| sync("Finance::TransactionLink", key) }
            ReceivablePayment.where(user_id: @book.user_id, ledger_transaction_id: id).pluck(:id).each { |key| sync("Finance::ReceivablePayment", key) }
            SettlementAllocation.where(user_id: @book.user_id, transaction_id: id).distinct.pluck(:settlement_id).each { |key| sync("Finance::Settlement", key) }
          end
        end
      end

      def self.transaction_facts(t)
        return unless t
        [t.slice(:amount, :booked_on, :category, :kind, :bank_account_id, :bank_posting_status,
          :settlement_status, :settled_into_id, :superseded_by_id, :deleted_at), t.denominated_currency, Amounts::Facts.resolve(t)[:posting]]
      end

      def self.fingerprint(source)
        facts = case source
        when BankAccount
          source.slice(:opening_balance, :opening_balance_on, :currency)
        when Transaction
          [transaction_facts(source), ReceivablePayment.where(user_id: source.user_id, ledger_transaction_id: source.id).exists?]
        when TransactionLink
          [source.slice(:status, :link_type, :fx_details), transaction_facts(source.from_transaction), transaction_facts(source.to_transaction)]
        when Settlement
          [source.slice(:status, :settled_amount, :settled_currency, :settlement_date, :fee_amount),
           source.allocations.includes(:finance_transaction).order(:id).map { |a| [a.transaction_id, a.settled_amount, a.finance_transaction.kind, a.finance_transaction.category] }]
        when ReceivableInvoice
          source.slice(:amount, :issued_on, :currency)
        when ReceivablePayment
          [source.slice(:invoice_id, :amount, :received_on, :ledger_transaction_id), source.invoice.currency, transaction_facts(source.ledger_transaction)]
        else
          return
        end
        Digest::SHA256.hexdigest(ActiveSupport::JSON.encode(facts))
      end

      private

      def sync(type, id)
        model, method = SOURCES.fetch(type)
        record = model.find_by(id: id, user_id: @book.user_id)
        previous = JournalEntry.posted.find_by(book_id: @book.id, source_type: type, source_id: id)
        signature = self.class.fingerprint(record) if record
        return if previous && signature && previous.source_fingerprint == signature

        @poster.reverse!(previous) if previous
        return unless record
        # Settlements own their posted lines. Their callback also schedules the purchase, to reverse
        # any earlier independent transaction posting without posting the same cash twice.
        return if record.is_a?(Transaction) && record.settlement_status != "not_required"
        result = @poster.public_send(method, record)
        if %i[missing_rate unbalanced].include?(result.status)
          Rails.logger.warn("Accounting post deferred for #{type} #{id}: #{result.status}")
        end
        result
      end
    end
  end
end
