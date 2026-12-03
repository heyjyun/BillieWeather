module Finance
  # Budget periods and recurrence (Budget spec §7). The Ruby twin of packages/finance-core/src/budget/periods.ts:
  # same rules, same fixture (packages/finance-core/fixtures/budget-periods.json), pure Date math on calendar
  # days in the user's time zone (User#finance_today / .local_date). See periods.ts for the window rules.
  #
  # A config is a hash with snake_case or camelCase keys:
  #   kind, month_start_day (1-28), week_start_day (0 Sunday .. 6 Saturday, default 1), fiscal_year_start_month
  #   (1-12), anchor_date, starts_on, ends_on.
  # A window is {from: Date, to: Date | nil}; nil `to` = open-ended.
  module BudgetPeriods
    KINDS = Domain::BUDGET_PERIOD_KINDS
    RECURRING = %w[daily weekly biweekly month quarter year].freeze
    ONE_OFF = %w[custom_range one_time until_goal_reached].freeze
    KEYS = {"kind" => :kind, "monthStartDay" => :month_start_day, "month_start_day" => :month_start_day,
            "weekStartDay" => :week_start_day, "week_start_day" => :week_start_day,
            "fiscalYearStartMonth" => :fiscal_year_start_month, "fiscal_year_start_month" => :fiscal_year_start_month,
            "anchorDate" => :anchor_date, "anchor_date" => :anchor_date, "startsOn" => :starts_on, "starts_on" => :starts_on,
            "endsOn" => :ends_on, "ends_on" => :ends_on}.freeze
    DATE_KEYS = %i[anchor_date starts_on ends_on].freeze
    DEFAULT_BIWEEKLY_ANCHOR = Date.new(2024, 1, 1) # a Monday

    module_function

    # Normalized config: symbol keys, Date values, integers. Invalid dates stay strings (see problems).
    def config(input)
      (input || {}).to_h.each_with_object({}) do |(key, value), out|
        name = KEYS[key.to_s]
        next unless name && !value.nil? && value != ""
        out[name] = if DATE_KEYS.include?(name)
          parse_date(value) || value.to_s
        elsif name == :kind
          value.to_s
        else
          Integer(value, exception: false) || value
        end
      end
    end

    # The persisted shape (snake_case strings, ISO dates) for a jsonb column.
    def dump(input)
      config(input).transform_keys(&:to_s).transform_values { |value| value.is_a?(Date) ? value.iso8601 : value }
    end

    # Legacy finance_budgets.period ("month" | "year") with the book's month start.
    def from_legacy(period, month_start_day = 1)
      (period.to_s == "year") ? {kind: "year"} : {kind: "month", month_start_day: month_start_day.to_i.clamp(1, 28)}
    end

    def recurring?(kind) = RECURRING.include?(kind.to_s)

    def parse_date(value)
      return value if value.is_a?(Date)
      text = value.to_s
      return unless /\A\d{4}-\d{2}-\d{2}\z/.match?(text)
      Date.iso8601(text)
    rescue Date::Error
      nil
    end

    # Same codes as periodProblems in periods.ts.
    def problems(input)
      c = config(input)
      return ["kind_invalid"] unless KINDS.include?(c[:kind])
      found = []
      found << "date_invalid" if DATE_KEYS.any? { |key| c.key?(key) && !c[key].is_a?(Date) }
      found << "starts_on_required" if ONE_OFF.include?(c[:kind]) && !c[:starts_on]
      found << "ends_on_required" if c[:kind] == "custom_range" && !c[:ends_on]
      found << "ends_before_starts" if c[:starts_on].is_a?(Date) && c[:ends_on].is_a?(Date) && c[:ends_on] < c[:starts_on]
      found << "month_start_day_invalid" if c.key?(:month_start_day) && !(c[:month_start_day].is_a?(Integer) && c[:month_start_day].between?(1, 28))
      found << "week_start_day_invalid" if c.key?(:week_start_day) && !(c[:week_start_day].is_a?(Integer) && c[:week_start_day].between?(0, 6))
      found << "fiscal_start_invalid" if c.key?(:fiscal_year_start_month) && !(c[:fiscal_year_start_month].is_a?(Integer) && c[:fiscal_year_start_month].between?(1, 12))
      found.uniq
    end

    # The window containing `on`, clipped to starts_on/ends_on for recurring kinds; nil outside the budget's life.
    def window(on, input)
      c = config(input)
      on = parse_date(on) || on
      return nil if c[:starts_on].is_a?(Date) && on < c[:starts_on]
      return nil if c[:ends_on].is_a?(Date) && on > c[:ends_on]
      clip(raw_window(on, c), c)
    end

    def next_window(win, input)
      c = config(input)
      return nil unless recurring?(c[:kind]) && win && win[:to]
      window(win[:to] + 1, c)
    end

    def previous_window(win, input)
      c = config(input)
      return nil unless recurring?(c[:kind]) && win
      window(win[:from] - 1, c)
    end

    # Windows overlapping [from, to], oldest first, at most `limit`.
    def windows_between(from, to, input, limit: 400)
      c = config(input)
      from, to = parse_date(from) || from, parse_date(to) || to
      return [] if to < from
      unless recurring?(c[:kind])
        only = window(c[:starts_on] || from, c)
        return (only && only[:from] <= to && (only[:to].nil? || only[:to] >= from)) ? [only] : []
      end
      cursor = (c[:starts_on].is_a?(Date) && c[:starts_on] > from) ? c[:starts_on] : from
      found = []
      while cursor <= to && found.size < limit
        win = window(cursor, c)
        break unless win && win[:to]
        found << win
        cursor = win[:to] + 1
      end
      found
    end

    def days(win) = win[:to] && (win[:to] - win[:from]).to_i + 1

    def elapsed_days(win, on)
      return 0 if on < win[:from]
      elapsed = (on - win[:from]).to_i + 1
      total = days(win)
      total ? [elapsed, total].min : elapsed
    end

    def elapsed_ratio(win, on)
      total = days(win)
      total && Rational(elapsed_days(win, on), total)
    end

    def key(win) = "#{win[:from].iso8601}..#{win[:to]&.iso8601 || "open"}"

    # The calendar date of `time` in an IANA zone (unknown zones fall back to UTC).
    def local_date(time, zone = "UTC")
      tz = ActiveSupport::TimeZone[zone.to_s] || ActiveSupport::TimeZone["UTC"]
      time = Time.iso8601(time) if time.is_a?(String)
      time.in_time_zone(tz).to_date
    end

    def raw_window(on, c)
      case c[:kind]
      when "daily" then {from: on, to: on}
      when "weekly"
        week_start = int(c[:week_start_day], 0, 6, 1)
        from = on - ((on.wday - week_start) % 7)
        {from: from, to: from + 6}
      when "biweekly"
        anchor = biweekly_anchor(c)
        start = anchor + ((on - anchor).to_i.div(14) * 14)
        {from: start, to: start + 13}
      when "month"
        start = int(c[:month_start_day], 1, 28, 1)
        first = Date.new(on.year, on.month, start)
        first <<= 1 if on.day < start
        {from: first, to: (first >> 1) - 1}
      when "quarter", "year"
        fiscal = int(c[:fiscal_year_start_month], 1, 12, 1)
        length = (c[:kind] == "quarter") ? 3 : 12
        offset = (on.month - fiscal) % 12
        first = Date.new(on.year, on.month, 1) << (offset % length)
        {from: first, to: (first >> length) - 1}
      else
        {from: c[:starts_on] || on, to: c[:ends_on]}
      end
    end

    def clip(win, c)
      return win unless recurring?(c[:kind])
      from = (c[:starts_on].is_a?(Date) && c[:starts_on] > win[:from]) ? c[:starts_on] : win[:from]
      to = (c[:ends_on].is_a?(Date) && win[:to] && c[:ends_on] < win[:to]) ? c[:ends_on] : win[:to]
      {from: from, to: to}
    end

    def biweekly_anchor(c)
      return c[:anchor_date] if c[:anchor_date].is_a?(Date)
      return c[:starts_on] if c[:starts_on].is_a?(Date)
      DEFAULT_BIWEEKLY_ANCHOR + ((int(c[:week_start_day], 0, 6, 1) - 1) % 7)
    end

    def int(value, min, max, fallback)
      value.is_a?(Integer) ? value.clamp(min, max) : fallback
    end

    private_class_method :raw_window, :clip, :biweekly_anchor, :int
  end
end
