module Finance
  module Financing
    # Payment frequency: periods per year, periodic rate and payment-date stepping.
    #
    # Conventions:
    # - periodic rate = annual percentage / 100 / periods_per_year (nominal rate, no compounding
    #   conversion), kept at Decimals::PRECISION significant digits.
    # - Dates step from the anchor (the first payment date, index 0) rather than from the previous
    #   date, so month-end anchors clamp per month and recover: Jan 31 -> Feb 28 -> Mar 31.
    #     weekly      anchor + 7*i days
    #     biweekly    anchor + 14*i days
    #     monthly     anchor >> i months
    #     quarterly   anchor >> 3*i months
    #     annually    anchor >> 12*i months
    #     semimonthly two payments per month: even index 2m -> anchor >> m; odd index 2m+1 ->
    #                 (anchor >> m) + 15 days. A 1st anchor gives the 1st & 16th; a 15th anchor gives
    #                 the 15th & 30th (the 2nd payment may slip into the next month for late anchors,
    #                 e.g. Jan 20 -> Feb 4, but order is always preserved because months are >= 28 days).
    class Frequency < Data.define(:key, :periods_per_year)
      PERIODS_PER_YEAR = {
        weekly: 52,
        biweekly: 26,
        semimonthly: 24,
        monthly: 12,
        quarterly: 4,
        annually: 1
      }.freeze

      # Returns a Frequency, or nil for an unknown key (callers turn nil into :unsupported).
      def self.fetch(key)
        return key if key.is_a?(Frequency)
        return nil if key.nil?
        symbol = key.to_s.strip.downcase.to_sym
        periods = PERIODS_PER_YEAR[symbol]
        periods && new(key: symbol, periods_per_year: periods)
      end

      def periodic_rate(annual_rate)
        Decimals.div(Decimals.parse(annual_rate), BigDecimal(100 * periods_per_year))
      end

      # Date of the payment at zero-based `index` counted from `anchor`.
      def date_for(anchor, index)
        case key
        when :weekly then anchor + (7 * index)
        when :biweekly then anchor + (14 * index)
        when :monthly then anchor >> index
        when :quarterly then anchor >> (3 * index)
        when :annually then anchor >> (12 * index)
        when :semimonthly
          month_anchor = anchor >> (index / 2)
          index.even? ? month_anchor : month_anchor + 15
        end
      end

      def dates(anchor, count) = Array.new(count) { |index| date_for(anchor, index) }
    end
  end
end
