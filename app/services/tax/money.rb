require "bigdecimal"

module Tax
  # Decimal amounts for the Tax domain. Authoritative amounts are BigDecimal, stored as strings ("1234.50"),
  # rounded half up to cents only where a calculation step says so. Never Float.
  module Money
    CENT = BigDecimal("0.01")
    MAX = BigDecimal("999999999999.99")

    module_function

    # A decimal from user input or stored data, or nil when blank/invalid. Accepts "1,234.50", "$1234", " 12 ".
    def parse(value)
      return value if value.is_a?(BigDecimal)
      return BigDecimal(value.to_s) if value.is_a?(Integer)
      text = value.to_s.strip.delete(",").delete_prefix("$").strip
      return nil unless text.match?(/\A-?\d{1,12}(\.\d{1,4})?\z/)
      number = BigDecimal(text)
      (number.abs > MAX) ? nil : number
    end

    def cents(value) = value.round(2, BigDecimal::ROUND_HALF_UP)

    def to_s(value) = if value.nil?
                        nil
                      else
                        cents(value).to_s("F").then { |text| text.include?(".") ? text.sub(/\.(\d)\z/, '.\10') : "#{text}.00" }
                      end

    def zero = BigDecimal(0)
  end
end
