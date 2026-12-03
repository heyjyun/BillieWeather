require "bigdecimal"

module BillieCommand
  # Decimal-safe parsing of plan parameter values, with dates resolved in the person's own time zone
  # (User#finance_today). Nothing here trusts a date the model computed for a relative expression.
  module Values
    class Invalid < StandardError
      attr_reader :param, :code

      def initialize(param, code)
        @param, @code = param, code
        super("#{param}: #{code}")
      end
    end

    RELATIVE_DATES = {"today" => 0, "yesterday" => 1, "day_before_yesterday" => 2}.freeze
    MAX_AMOUNT = BigDecimal("1e12")

    module_function

    # "6.5" / "6.50" / "1,234.56" / "1.234,56" → BigDecimal("6.5"). Rejects 0, negatives, >2 decimals.
    def decimal(param, raw)
      text = raw.to_s.strip.delete(" ").sub(/\A[$¥€£]/, "")
      text = if text.match?(/\A\d{1,3}(\.\d{3})+,\d{1,2}\z/) then text.delete(".").tr(",", ".")
      elsif text.match?(/\A\d{1,3}(,\d{3})+(\.\d+)?\z/) then text.delete(",")
      elsif text.match?(/\A\d+,\d{1,2}\z/) then text.tr(",", ".")
      else text
      end
      raise Invalid.new(param, "amount_invalid") unless text.match?(/\A\d+(\.\d+)?\z/)
      value = BigDecimal(text)
      raise Invalid.new(param, "amount_zero") if value.zero?
      raise Invalid.new(param, "amount_precision") if value != value.round(2)
      raise Invalid.new(param, "amount_too_large") if value >= MAX_AMOUNT
      value
    end

    def currency(param, raw)
      code = raw.to_s.strip.upcase
      raise Invalid.new(param, "currency_invalid") unless Finance::Fx::Registry::UNITS.key?(code)
      code
    end

    def date(param, raw, today)
      text = raw.to_s.strip.downcase
      return today - RELATIVE_DATES[text] if RELATIVE_DATES.key?(text)
      value = Date.iso8601(text)
      # A financial record more than 10 years back or 1 year ahead is almost certainly a misreading.
      raise Invalid.new(param, "date_out_of_range") unless value.between?(today - 3650, today + 366)
      value
    rescue Date::Error
      raise Invalid.new(param, "date_invalid")
    end

    # Returns [from, to, preset]. Presets are computed here, from the trusted today.
    def period(param, raw, today)
      text = raw.to_s.strip.downcase
      if (match = text.match(/\A(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})\z/))
        from, to = Date.iso8601(match[1]), Date.iso8601(match[2])
        raise Invalid.new(param, "period_invalid") if from > to || from < today - 3650
        return [from, to, "custom"]
      end
      range = case text
      when "today" then [today, today]
      when "yesterday" then [today - 1, today - 1]
      when "this_week" then [today.beginning_of_week, today]
      when "last_week" then [today.beginning_of_week - 7, today.beginning_of_week - 1]
      when "this_month" then [today.beginning_of_month, today]
      when "last_month" then [today.prev_month.beginning_of_month, today.prev_month.end_of_month]
      when "last_3_months" then [(today << 2).beginning_of_month, today]
      when "last_6_months" then [(today << 5).beginning_of_month, today]
      when "last_30_days" then [today - 29, today]
      when "last_90_days" then [today - 89, today]
      when "this_year", "year_to_date" then [today.beginning_of_year, today]
      when "last_year" then [today.prev_year.beginning_of_year, today.prev_year.end_of_year]
      when "all_time" then [nil, today]
      else raise Invalid.new(param, "period_invalid")
      end
      [*range, text]
    rescue Date::Error
      raise Invalid.new(param, "period_invalid")
    end

    def integer(param, raw, min:, max:)
      text = raw.to_s.strip
      raise Invalid.new(param, "integer_invalid") unless text.match?(/\A\d{1,6}\z/)
      value = text.to_i
      raise Invalid.new(param, "integer_out_of_range") unless value.between?(min || 0, max || 1_000_000)
      value
    end

    def text(param, raw, max:, preserve_spelling: false)
      value = Normalizer.call(raw.to_s, preserve_spelling: preserve_spelling)
      raise Invalid.new(param, "text_invalid") if value.empty?
      raise Invalid.new(param, "text_too_long") if value.length > (max || 200)
      value
    end

    # "6.5" → "6.50", decimal-only (never through Float).
    def money(amount)
      value = amount.to_d.round(2)
      value = value.abs if value.zero? # never "-0.00"
      whole, fraction = value.to_s("F").split(".")
      "#{whole}.#{(fraction || "").ljust(2, "0")}"
    end
  end
end
