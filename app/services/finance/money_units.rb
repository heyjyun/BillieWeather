require "bigdecimal"

module Finance
  # Canonical, exact money-unit arithmetic: how many decimal places a currency has, and conversion between decimal
  # amounts and integer minor units. Dependency-free (only Fx::Registry's currency table), never uses Float.
  # Design and the audit it answers: docs/campaigns/task-01/CURRENCY-PRECISION.md.
  #
  # Rules
  # - The exponent of a currency is Fx::Registry::UNITS (packages/finance-core/schema/currencies.json): JPY 0, USD 2, KWD 3.
  # - Rounding is half-even (banker's), identical to Fx::Registry.fixed. It is the only rounding mode here.
  # - An unknown currency code raises UnknownCurrency (an ArgumentError). A silent default of 2 would turn a typo or
  #   an unregistered code into a wrong number of decimals on a money path; callers that really want a fallback pass
  #   `default:` to .places explicitly.
  # - Floats are refused (ArgumentError "float_amount"): they cannot carry an exact decimal. Pass BigDecimal, Integer,
  #   Rational or a decimal String.
  # - Nothing here changes how the application stores money today (numeric(15,2), JSON "cents" at scale 2); see the doc.
  module MoneyUnits
    class UnknownCurrency < ArgumentError; end

    class Unrepresentable < ArgumentError; end

    DECIMAL_TEXT = /\A[+-]?\d{1,30}(?:\.\d{1,30})?\z/

    module_function

    # Decimal places (minor-unit exponent) of `currency`.
    def places(currency, default: nil)
      code = currency.to_s
      Fx::Registry::UNITS.fetch(code) do
        return default unless default.nil?
        raise UnknownCurrency, "unknown_currency:#{code}"
      end
    end

    # Exact Rational for BigDecimal / Integer / Rational / decimal String. Never Float.
    def exact(amount)
      case amount
      when Rational then amount
      when Integer then Rational(amount)
      when BigDecimal
        raise ArgumentError, "invalid_amount" unless amount.finite?
        Rational(amount.to_s("F"))
      when String
        raise ArgumentError, "invalid_amount" unless amount.strip.match?(DECIMAL_TEXT)
        Rational(amount.strip)
      when Float then raise ArgumentError, "float_amount"
      else raise ArgumentError, "invalid_amount"
      end
    end

    # Integer minor units, rounded half-even to the currency's places. 12.345 USD -> 1234; 1.5 JPY -> 2; 1.2345 KWD -> 1234.
    def minor(amount, currency)
      (exact(amount) * 10**places(currency)).round(half: :even)
    end

    # BigDecimal major units for integer minor units. 1234, "KWD" -> 1.234. Exact.
    def major(minor_units, currency)
      raise ArgumentError, "minor_not_integer" unless minor_units.is_a?(Integer)
      BigDecimal("#{minor_units}e-#{places(currency)}")
    end

    # The amount rounded half-even to the currency's places, as a BigDecimal. Agrees with Fx::Registry.fixed.
    def round(amount, currency)
      major(minor(amount, currency), currency)
    end

    # True when the amount has no digit beyond the currency's places (1.50 JPY: false; 1.250 KWD: true).
    def representable?(amount, currency)
      (exact(amount) * 10**places(currency)).denominator == 1
    end

    # True when the amount fits a column of the given decimal scale exactly (today finance_transactions.amount is
    # numeric(15,2), so scale: 2). Independent of the currency: 1.50 JPY is storable but not representable in JPY.
    def storable?(amount, currency = nil, scale: 2)
      places(currency) if currency # an unknown code is still an error
      (exact(amount) * 10**scale).denominator == 1
    end

    # {minor:, exponent:, currency:}: an amount as it should travel on a wire that is correct for every exponent.
    # Refuses an amount with digits beyond the currency's places unless `round: true` (half-even), so a wire value is
    # never a silent approximation.
    def wire(amount, currency, round: false)
      raise Unrepresentable, "amount_precision" unless round || representable?(amount, currency)
      {minor: minor(amount, currency), exponent: places(currency), currency: currency.to_s}
    end
  end
end
