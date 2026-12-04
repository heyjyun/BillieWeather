module Finance
  module Reports
    # Ruby mirror of packages/reporting/src/studio/period.ts (Reports 2.0 period presets and comparison
    # windows). Both run packages/reporting/fixtures/parity/periods.json, so a definition resolves to the
    # same dates on the web and on desktop. `today` is always passed in (the person's finance_today).
    #
    #   this_month      month start .. today
    #   last_month      the whole previous month
    #   last_N_months   N whole calendar months including the current one, ending today
    #   year_to_date    Jan 1 .. today
    #   last_year       the whole previous year
    #   all_time        start nil .. today
    #   custom          exactly the given range
    #
    # previous_period: the same-length window immediately before (whole calendar months shift by months);
    # previous_year: one year back, Feb 29 clamped to Feb 28, whole months kept whole. all_time has none.
    module Period
      Resolved = Data.define(:start, :end, :label)
      LAST_N = {"last_3_months" => 3, "last_6_months" => 6, "last_12_months" => 12}.freeze

      module_function

      def resolve(period, today)
        period = period.to_h.transform_keys(&:to_s)
        today = Date.iso8601(today.to_s)
        preset = period.fetch("preset")
        case preset
        when "this_month" then Resolved.new(today.beginning_of_month, today, preset)
        when "last_month" then Resolved.new(today.prev_month.beginning_of_month, today.prev_month.end_of_month, preset)
        when *LAST_N.keys then Resolved.new((today << (LAST_N.fetch(preset) - 1)).beginning_of_month, today, preset)
        when "year_to_date" then Resolved.new(Date.new(today.year, 1, 1), today, preset)
        when "last_year" then Resolved.new(Date.new(today.year - 1, 1, 1), Date.new(today.year - 1, 12, 31), preset)
        when "all_time" then Resolved.new(nil, today, preset)
        when "custom" then Resolved.new(Date.iso8601(period.fetch("start")), Date.iso8601(period.fetch("end")), preset)
        else raise ArgumentError, "unknown_period"
        end
      end

      def comparison(resolved, kind)
        return nil if kind.to_s == "none" || resolved.start.nil?
        months = whole_months(resolved)
        if kind.to_s == "previous_year"
          start = resolved.start.prev_year # Date#prev_year clamps Feb 29 to Feb 28
          finish = months ? (start >> (months - 1)).end_of_month : resolved.end.prev_year
          return Resolved.new(start, finish, "custom")
        end
        return Resolved.new(resolved.start << months, resolved.start - 1, "custom") if months
        length = (resolved.end - resolved.start).to_i + 1
        Resolved.new(resolved.start - length, resolved.start - 1, "custom")
      end

      # The window facts must cover: the period unioned with its comparison period.
      def facts_window(definition, today)
        definition = definition.to_h.transform_keys(&:to_s)
        period = resolve(definition.fetch("period"), today)
        other = comparison(period, definition.fetch("comparison", "none"))
        return {start: period.start, end: period.end} unless other
        {start: (period.start && other.start) ? [period.start, other.start].min : nil, end: [period.end, other.end].max}
      end

      def whole_months(resolved)
        return nil unless resolved.start && resolved.start.day == 1 && resolved.end == resolved.end.end_of_month
        (resolved.end.year * 12 + resolved.end.month) - (resolved.start.year * 12 + resolved.start.month) + 1
      end

      # Bucket keys: day "2026-12-03", week = the ISO week's Monday, month "2026-12", quarter "2026-Q4", year "2026".
      def bucket_key(date, granularity)
        date = Date.iso8601(date.to_s)
        case granularity.to_s
        when "day" then date.iso8601
        when "week" then (date - (date.cwday - 1)).iso8601
        when "month" then date.strftime("%Y-%m")
        when "quarter" then "#{date.year}-Q#{(date.month - 1) / 3 + 1}"
        when "year" then date.year.to_s
        else raise ArgumentError, "unknown_granularity"
        end
      end
    end
  end
end
