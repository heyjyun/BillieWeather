module Finance
  module Accounting
    # Re-read committed source facts at execution time. Duplicate and out-of-order jobs converge
    # on the same immutable entry. Corrections reverse the old entry under the same book lock.
    class AutomaticPosting
      class MissingExchangeRate < StandardError; end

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
        @book.with_lock(requires_new: true) do
          target = {book_id: @book.id, source_type: type, source_id: id}
          begin
            JournalEntry.transaction(requires_new: true) { refresh_sources(type, id) }
            PendingAccountingPost.where(target).delete_all
          rescue MissingExchangeRate => error
            @poster = Poster.new(@book)
            PendingAccountingPost.upsert(target.merge(rate_on: Date.iso8601(error.message)),
              unique_by: [:book_id, :source_type, :source_id])
          end
        end
      end

      def reconcile
        dates = {Finance::BankAccount => :opening_balance_on, Finance::ReceivableInvoice => :issued_on,
                 Finance::Transaction => :booked_on, Finance::Settlement => :settlement_date,
                 Finance::TransactionLink => :created_at, Finance::ReceivablePayment => :received_on}
        sources = dates.flat_map.with_index do |(model, field), order|
          model.where(user_id: @book.user_id).pluck(:id, field, :created_at).map do |id, date, created|
            [date&.to_date || created.to_date, order, id, model.name]
          end
        end
        # Direct SQL and bulk destruction can bypass model callbacks. Reconcile any orphaned
        # active entries against their source type before replaying the surviving facts.
        dates.each_key do |model|
          missing = Finance::JournalEntry.posted.where(book_id: @book.id, source_type: model.name)
            .where.not(source_id: model.where(user_id: @book.user_id).select(:id)).distinct.pluck(:source_id)
          missing.each { |id| refresh(model.name, id) }
        end
        sources.sort.each { |_, _, id, type| refresh(type, id) }
        sources.size
      end

      def self.transaction_facts(t)
        return unless t
        [t.slice(:amount, :booked_on, :category, :kind, :bank_account_id, :bank_posting_status,
          :settlement_status, :settled_into_id, :superseded_by_id, :deleted_at), t.denominated_currency, Amounts::Facts.resolve(t)[:posting]]
      end

      def self.fingerprint(source, write_off: false)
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
          write_off ? source.slice(:status, :written_off_amount, :written_off_on, :currency, :write_off_reason) : source.slice(:amount, :issued_on, :currency)
        when ReceivablePayment
          [source.slice(:invoice_id, :amount, :received_on, :ledger_transaction_id), source.invoice.currency, transaction_facts(source.ledger_transaction)]
        else
          return
        end
        Digest::SHA256.hexdigest(ActiveSupport::JSON.encode(facts))
      end

      private

      def refresh_sources(type, id)
        sync(type, id)
        sync(type, id, write_off: true) if type == "Finance::ReceivableInvoice"
        if type == "Finance::Transaction"
          links = TransactionLink.where(user_id: @book.user_id)
          links.where(from_transaction_id: id).or(links.where(to_transaction_id: id)).pluck(:id).each { |key| sync("Finance::TransactionLink", key) }
          ReceivablePayment.where(user_id: @book.user_id, ledger_transaction_id: id).pluck(:id).each { |key| sync("Finance::ReceivablePayment", key) }
          SettlementAllocation.where(user_id: @book.user_id, transaction_id: id).distinct.pluck(:settlement_id).each { |key| sync("Finance::Settlement", key) }
        end
      end

      def sync(type, id, write_off: false)
        model, method = SOURCES.fetch(type)
        record = model.find_by(id: id, user_id: @book.user_id)
        entries = JournalEntry.posted.where(book_id: @book.id, source_type: type, source_id: id)
        if model == ReceivableInvoice
          entries = entries.where(entry_type: write_off ? "adjustment" : "accrual")
          method = :post_write_off if write_off
        end
        previous = entries.first
        signature = self.class.fingerprint(record, write_off: write_off) if record
        return if previous && signature && previous.source_fingerprint == signature

        @poster.reverse!(previous) if previous
        return unless record
        # Settlements own their posted lines. Their callback also schedules the purchase, to reverse
        # any earlier independent transaction posting without posting the same cash twice.
        return if record.is_a?(Transaction) && record.settlement_status != "not_required"
        result = @poster.public_send(method, record)
        raise MissingExchangeRate, result.reason.iso8601 if result.status == :missing_rate
        raise Poster::Unbalanced if result.status == :unbalanced
        result
      end
    end
  end
end
