module Finance
  module Receivables
    # A customer's observed payment history as of a date, built only from the person's own recorded
    # invoices and payments. Nothing is imputed: when fewer than MIN_SETTLED invoices were settled
    # by `as_of`, the history is "insufficient" and every history-based statistic is nil.
    class History
      MIN_SETTLED = 3

      attr_reader :settled_count, :on_time_count, :write_off_count, :partial_payer_count

      # invoices: the customer's ReceivableInvoice records (payments preloaded). The invoice being
      # scored is excluded by the caller when it matters (an open invoice is never "settled").
      def initialize(invoices, as_of:)
        @as_of = as_of
        settled = invoices.filter_map do |invoice|
          on = Receivables.settled_on(invoice, as_of)
          [invoice, on] if on
        end
        @settled_count = settled.size
        @on_time_count = settled.count { |invoice, on| on <= invoice.due_on }
        @days_late = settled.map { |invoice, on| [(on - invoice.due_on).to_i, 0].max }
        @amounts = settled.map { |invoice, _on| invoice.amount.to_d }
        @partial_payer_count = settled.count { |invoice, _on| invoice.payments.count { |payment| payment.received_on <= as_of } > 1 }
        @write_off_count = invoices.count { |invoice| invoice.written_off? && invoice.written_off_on <= as_of }
      end

      def sufficient? = @settled_count >= MIN_SETTLED

      def status = sufficient? ? "sufficient" : "insufficient_data"

      def on_time_ratio = (sufficient? ? (@on_time_count.to_f / @settled_count).round(4) : nil)

      def average_days_late = (sufficient? ? (@days_late.sum.to_f / @days_late.size).round(2) : nil)

      # The median settled amount: the customer's typical invoice.
      def typical_amount
        return unless sufficient?
        sorted = @amounts.sort
        mid = sorted.size / 2
        sorted.size.odd? ? sorted[mid] : ((sorted[mid - 1] + sorted[mid]) / 2)
      end

      def to_h
        {status: status, settled_count: @settled_count, minimum_required: MIN_SETTLED,
         on_time_ratio: on_time_ratio, average_days_late: average_days_late,
         typical_amount: typical_amount&.round(2)&.to_s("F"), write_off_count: @write_off_count}
      end
    end
  end
end
