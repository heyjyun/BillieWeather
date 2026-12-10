require "bigdecimal"

module Finance
  module Receivables
    # The one rule for a receivable money input (invoice amount, payment, promise, credit note): the value is
    # stored exactly as entered or refused, never rounded (PWA-161).
    #
    # The receivable columns are numeric(15,2), so PostgreSQL and the Active Record decimal type both round a third
    # decimal half-up without a word: "100.005" became 100.01. A currency with fewer places is held to its own
    # (JPY 100.5 is refused, as the ledger refuses it); a three-decimal currency is held to the two the column can
    # store (docs/campaigns/task-01/CURRENCY-PRECISION.md). An unregistered currency code gets two.
    #
    # Text must be a plain decimal ("1250", "1250.50"): exponent notation ("1e3"), NaN, Infinity, digit
    # separators and empty text are refused. Callers decide sign and range.
    module ExactAmount
      COLUMN_SCALE = 2
      PLAIN = /\A[+-]?\d{1,30}(?:\.\d{1,30})?\z/

      module_function

      # BigDecimal for `raw`, or ArgumentError "invalid_amount" (not a plain finite decimal) / "amount_precision"
      # (more decimals than `currency` and the column hold).
      def parse(raw, currency)
        value = decimal(raw)
        raise ArgumentError, "amount_precision" unless value == value.round(places(currency))
        value
      end

      def exact?(raw, currency)
        parse(raw, currency)
        true
      rescue ArgumentError
        false
      end

      def places(currency)
        [Finance::MoneyUnits.places(currency, default: COLUMN_SCALE), COLUMN_SCALE].min
      end

      def decimal(raw)
        value =
          case raw
          when BigDecimal then raw
          when Integer then BigDecimal(raw)
          when Rational then BigDecimal(raw, 40)
          when Float then raw.finite? ? BigDecimal(raw.to_s) : nil
          when String then raw.strip.match?(PLAIN) ? BigDecimal(raw.strip) : nil
          end
        raise ArgumentError, "invalid_amount" unless value&.finite?
        value
      end
    end
  end
end
