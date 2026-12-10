require "bigdecimal"

module Finance
  module Receivables
    # Shared cross-currency conversion for Receivables services (audit item 8: a customer can have
    # invoices in more than one currency, and one person's whole receivables book can span several
    # currencies, so every total MUST be expressed in one reporting currency, never summed or
    # compared raw across currencies). Finance::Receivables::Analysis already did this correctly for
    # its own invoice totals (see its private #conversion); this extracts the same logic so
    # Evaluation and CustomerProfile -- which previously summed amounts in whatever currency each
    # snapshot/invoice happened to be in -- can reuse it instead of repeating (or worse, omitting) it.
    #
    # When no rate is known for a given date, the amount is excluded from the total and counted in
    # `missing`, never silently treated as 1:1 or dropped without a trace.
    class Currency
      def initialize(to:)
        @to = to
        @rates = {}
      end

      # Returns the converted BigDecimal amount, or nil if no rate is known for `from` on `on`. The
      # caller (CustomerProfile#convert_sum, Evaluation#convert_sum) is responsible for counting a
      # nil result as one missing valuation for whatever row it was converting, the same granularity
      # Finance::Receivables::Analysis already uses for its own `missing_valuations` -- this class
      # only caches the underlying rate lookup, so looking up the same (currency, date) pair for
      # several different totals does one query, not one per total.
      def convert(amount, from:, on:)
        return BigDecimal(amount.to_s) if from == @to
        rate = rate_for(from, on)
        return nil unless rate
        (BigDecimal(amount.to_s) * rate).round(Fx::Registry::UNITS.fetch(@to, 2))
      end

      private

      def rate_for(from, on)
        key = [from, on]
        return @rates[key] if @rates.key?(key)
        sheet = Fx::Store.new.latest(on: on)
        # The exact rate (PWA-002): converted_amount of one unit is rounded to the target's minor unit,
        # so 1 JPY became 0.01 USD and every JPY total was overstated by about half.
        result = (Fx::Valuation.new(snapshot: sheet, on: on).convert(amount: BigDecimal(1), from: from, to: @to) if sheet)
        @rates[key] = (BigDecimal(result[:rate].to_s) if result&.dig(:converted_amount))
      rescue => error
        Rails.logger.warn("Receivables conversion unavailable (#{error.class}).")
        @rates[key] = nil
      end
    end
  end
end
