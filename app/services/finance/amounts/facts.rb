module Finance
  module Amounts
    # Builds Resolver facts from stored records. Batch-friendly: pass preloaded allocations to avoid N+1.
    module Facts
      USER_ENTERED = %w[manual receipt recurring].freeze

      module_function

      def for(transaction, allocations: nil)
        allocations ||= SettlementAllocation.joins(:settlement).merge(Settlement.confirmed)
          .where(transaction_id: transaction.id).includes(:settlement).to_a
        {
          recorded: {amount: transaction.amount, currency: transaction.denominated_currency},
          original: (transaction.original_currency ? {amount: transaction.original_amount, currency: transaction.original_currency} : nil),
          user_entered: USER_ENTERED.include?(transaction.entry_origin),
          bank_posting_status: transaction.bank_posting_status,
          settlement_status: transaction.settlement_status,
          allocations: allocations.map { |a| allocation(a) }
        }
      end

      def allocation(a)
        s = a.settlement
        {settled_amount: a.settled_amount, settled_currency: s.settled_currency, original_amount: a.original_amount,
         settlement_date: s.settlement_date.iso8601, rate: s.effective_fx_rate, rate_from: s.rate_from_currency,
         rate_source: s.rate_source}
      end

      def resolve(transaction, allocations: nil) = Resolver.resolve(self.for(transaction, allocations: allocations))

      # {transaction_id => [allocations]} for a batch.
      def allocations_for(ids)
        SettlementAllocation.joins(:settlement).merge(Settlement.confirmed).where(transaction_id: ids)
          .includes(:settlement).group_by(&:transaction_id)
      end
    end
  end
end
