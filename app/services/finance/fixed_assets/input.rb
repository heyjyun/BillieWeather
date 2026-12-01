module Finance
  module FixedAssets
    # Form input. A blank amount is unknown (nil), never 0. Accepts "1,234.56", "1 234,56" and "1.234,56".
    module Input
      module_function

      # Returns BigDecimal, nil for blank, or :invalid.
      def money(value)
        text = value.to_s.strip.delete("   '")
        return nil if text.empty?
        text = if text.match?(/\A-?\d{1,3}(\.\d{3})+(,\d{1,2})?\z/) || text.match?(/\A-?\d+,\d{1,2}\z/)
          text.delete(".").tr(",", ".")
        else
          text.delete(",")
        end
        number = BigDecimal(text, exception: false)
        (number&.finite?) ? number : :invalid
      end

      def date(value)
        text = value.to_s.strip
        return nil if text.empty?
        Date.iso8601(text)
      rescue Date::Error
        :invalid
      end

      def percent(value)
        number = money(value)
        number.nil? ? nil : number
      end
    end
  end
end
