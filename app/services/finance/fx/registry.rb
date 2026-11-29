require "json"
require "bigdecimal"

module Finance
  module Fx
    module Registry
      DATA = JSON.parse(File.read(File.expand_path("../../../../packages/finance-core/schema/currencies.json", __dir__)), freeze: true)
      UNITS = DATA.fetch("iso").merge(DATA.fetch("market"), DATA.fetch("historical")).freeze
      SELECTABLE = (DATA.fetch("iso").keys + DATA.fetch("market").keys).sort.freeze

      def self.decimal(value)
        text = value.is_a?(BigDecimal) ? value.to_s("F") : value.to_s
        raise ArgumentError, "invalid_decimal" unless !value.is_a?(Float) && text.match?(/\A[+-]?\d{1,30}(?:\.\d{1,30})?\z/)
        Rational(text)
      end

      def self.fixed(value, places)
        units = (value * 10**places).round(half: :even)
        sign = units.negative? ? "-" : ""
        whole, fraction = units.abs.divmod(10**places)
        places.zero? ? "#{sign}#{whole}" : "#{sign}#{whole}.#{fraction.to_s.rjust(places, "0")}"
      end
    end
  end
end
