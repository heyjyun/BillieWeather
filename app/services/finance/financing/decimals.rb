module Finance
  module Financing
    # Number helpers shared by the Financing Engine.
    #
    # Conventions:
    # - Every amount and rate is a BigDecimal. Floats are converted through their decimal string
    #   (BigDecimal("0.1"), not the binary 0.1000000000000000055...). Strings must be plain numbers.
    # - Intermediate arithmetic keeps PRECISION significant digits; money is rounded to cents with
    #   ROUND_HALF_UP (not banker's rounding) only where a per-period amount is posted.
    # - Ratios are rounded half-up to RATIO_SCALE decimals.
    module Decimals
      PRECISION = 40
      RATIO_SCALE = 6

      class InvalidNumber < ArgumentError; end

      module_function

      # nil / blank -> nil; anything unparseable raises InvalidNumber.
      def parse(value)
        case value
        when nil then nil
        when BigDecimal then value
        when Integer then BigDecimal(value)
        when Rational then BigDecimal(value, PRECISION)
        when Float
          raise InvalidNumber, "non-finite number" unless value.finite?
          BigDecimal(value.to_s)
        when String
          stripped = value.strip
          return nil if stripped.empty?
          BigDecimal(stripped)
        else
          raise InvalidNumber, "not a number: #{value.class}"
        end
      rescue ArgumentError, TypeError => e
        raise InvalidNumber, e.message
      end

      def cents(value) = value.round(2, :half_up)

      def ratio(value) = value.round(RATIO_SCALE, :half_up)

      def div(numerator, denominator) = numerator.div(denominator, PRECISION)

      def zero = BigDecimal(0)

      # Names of the keys in `fields` whose value is nil or a blank string.
      def missing(fields)
        fields.select { |_name, value| value.nil? || (value.respond_to?(:empty?) && value.empty?) }.keys
      end
    end
  end
end
