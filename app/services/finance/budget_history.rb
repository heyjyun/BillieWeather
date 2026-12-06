module Finance
  # Budget period history, comparisons and forecasting data (Budget spec §7 history records, §13 history and
  # archive, §16 monitoring/forecasting). Pure helpers (.rows, .compare, .forecast) are the Ruby twins of
  # packages/finance-core/src/budget/history.ts; the instance side reads and closes a budget's periods.
  #
  # Closing a period writes one immutable finance_budget_periods row (plan, carried-in, actuals, carry-out,
  # per-line results). It is derived bookkeeping, not a financial mutation: it never changes the budget's plan,
  # transactions or balances, and re-running it is a no-op (unique budget_id + starts_on).
  class BudgetHistory
    # rows: [{from:, to:, planned:, carried_in:, spent:, closed:}] → adds available, variance, utilization, over.
    def self.rows(records)
      records.sort_by { |record| record[:from] }.map do |record|
        available = [record[:planned].to_d + record[:carried_in].to_d, 0.to_d].max
        variance = available - record[:spent].to_d
        record.merge(available: available, variance: variance, utilization: available.positive? ? record[:spent].to_d / available : nil, over: variance.negative?)
      end
    end

    def self.compare(records, current = nil)
      closed = rows(records.reject { |record| record.equal?(current) || record[:closed] == false })
      spent = closed.map { |row| row[:spent].to_d }
      average = spent.any? ? (spent.sum / spent.size).round(2) : nil
      previous = closed.last
      now = current && current[:spent].to_d
      change = (previous && now) ? now - previous[:spent].to_d : nil
      {periods: closed.size, average_spent: average, change_from_previous: change,
       change_from_previous_percent: (change && previous[:spent].to_d.nonzero?) ? (change / previous[:spent].to_d * 100).round(2) : nil,
       change_from_average: (average && now) ? now - average : nil,
       over_count: closed.count { |row| row[:over] }, under_count: closed.count { |row| !row[:over] }, trend: trend(spent)}
    end

    def self.trend(values)
      return "insufficient_data" if values.size < 3
      n = values.size
      mean_x = (n - 1) / 2.0
      mean_y = values.sum.to_f / n
      num = values.each_with_index.sum { |y, x| (x - mean_x) * (y.to_f - mean_y) }
      den = values.each_index.sum { |x| (x - mean_x)**2 }
      slope = num / den
      return "flat" if mean_y.zero? || (slope * (n - 1)).abs <= mean_y.abs * 0.02
      slope.positive? ? "rising" : "falling"
    end

    # §16 end-of-period projection; unreliable early, open-ended or without a plan (limitation says why).
    def self.forecast(window:, today:, available:, spent:, upcoming_recurring: 0, minimum_days: 3)
      total = BudgetPeriods.days(window)
      elapsed = BudgetPeriods.elapsed_days(window, today)
      available, spent, upcoming = available.to_d, spent.to_d, upcoming_recurring.to_d
      limitation = if total.nil? then "open_ended"
      elsif !available.positive? then "no_plan"
      elsif elapsed < [minimum_days, total].min then "too_early"
      end
      projected = if limitation.nil?
        (elapsed >= total) ? spent : (spent / elapsed * total).round(2) + upcoming
      end
      days_left = total && total - elapsed
      ratio = BudgetPeriods.elapsed_ratio(window, today)
      utilization = available.positive? ? spent / available : nil
      {elapsed_days: elapsed, total_days: total, utilization: utilization, elapsed_ratio: ratio,
       pace_ratio: (utilization && ratio&.positive?) ? utilization / ratio : nil, reliable: limitation.nil?, limitation: limitation,
       projected_spent: projected, projected_variance: projected && available - projected, projected_over: projected.present? && projected > available,
       remaining: available - spent,
       daily_allowance: (days_left && days_left.positive?) ? ([available - spent - upcoming, 0].max / days_left).floor(2) : nil}
    end

    def initialize(user, today: user.finance_today, tree: Finance::CategoryTree.new(user))
      @user, @today, @tree = user, today, tree
      @month_start = Finance::Book.default_for(user).month_start_day
    end

    def scope_for(budget)
      stored = budget.has_attribute?(:scope_rules) ? budget[:scope_rules].presence : nil
      stored ? BudgetScopes.normalize(stored) : BudgetScopes.from_legacy(category: budget.category, project_id: budget.project_id)
    end

    def currency_for(budget) = budget.currency.presence || @user.finance_profile&.currency || "USD"
    def period_for(budget) = BudgetLifecycle.period_config(budget, @month_start)

    # A pending one-off override for the period starting on this date (§7 "period-specific overrides"),
    # set by Finance::BudgetActions#set_period_override. nil when this period uses the ordinary plan.
    def period_override_for(budget, starts_on)
      value = budget.method_inputs.dig("period_overrides", starts_on.iso8601, "amount")
      value && BigDecimal(value)
    end

    # Live numbers for one window (no persistence): planned, carried-in, spent, unconverted rows.
    def measure(budget, window, carried_in: 0.to_d)
      spending = BudgetScopes.new(@user, tree: @tree).spending(scope_for(budget), currency: currency_for(budget), window: window)
      planned = period_override_for(budget, window[:from]) || budget.amount
      {from: window[:from], to: window[:to], planned: planned, carried_in: carried_in, spent: spending[:spent], missing: spending[:missing_ids].size}
    end

    # The current period with forecast and comparison against the closed history (§16).
    def current(budget)
      window = BudgetPeriods.window(@today, period_for(budget))
      return nil unless window
      closed = closed_records(budget)
      last = closed.last
      carry = (last && last[:to] && last[:to] + 1 == window[:from]) ? last[:carry_out].to_d : 0.to_d
      record = measure(budget, window, carried_in: carry).merge(closed: false)
      available = BudgetRollover.available_with_carry(record[:planned], carry)
      record.merge(available: available, forecast: self.class.forecast(window: window, today: @today, available: available, spent: record[:spent]),
        comparison: self.class.compare(closed, record))
    end

    def closed_records(budget)
      return [] unless BudgetPeriod.available?
      BudgetPeriod.where(budget_id: budget.id).closed.chronological.map do |row|
        {from: row.starts_on, to: row.ends_on, planned: row.planned_amount, carried_in: row.carried_in, spent: row.spent.to_d,
         carry_out: row.carry_out.to_d, closed: true, lines: row.lines, overrides: row.overrides}
      end
    end

    # Close every finished window of a recurring budget that has no closed row yet, oldest first, chaining
    # rollover. Returns the newly closed rows. Idempotent and safe to run on every page load or schedule.
    def close_due_periods(budget, limit: 400)
      return [] unless BudgetPeriod.available? && BudgetLifecycle.tracks_transactions?(budget.status)
      config = period_for(budget)
      return [] unless BudgetPeriods.recurring?(config[:kind])
      first_day = config[:starts_on].is_a?(Date) ? config[:starts_on] : BudgetPeriods.local_date(budget.created_at, @user.time_zone.presence || User::FINANCE_DEFAULT_TIME_ZONE)
      existing = BudgetPeriod.where(budget_id: budget.id).pluck(:starts_on).to_set
      previous = BudgetPeriod.where(budget_id: budget.id).closed.chronological.last
      policy = budget.has_attribute?(:rollover_policy) ? budget[:rollover_policy] : {}
      created = []
      consumed_overrides = []
      BudgetPeriods.windows_between(first_day, @today - 1, config, limit: limit).each do |window|
        next unless window[:to] && window[:to] < @today
        if existing.include?(window[:from])
          previous = BudgetPeriod.find_by(budget_id: budget.id, starts_on: window[:from]) || previous
          next
        end
        carried_in = (previous && previous.ends_on && previous.ends_on + 1 == window[:from]) ? previous.carry_out.to_d : 0.to_d
        measured = measure(budget, window, carried_in: carried_in)
        override = period_override_for(budget, window[:from])
        result = BudgetRollover.compute({planned: measured[:planned], carried_in: carried_in, spent: measured[:spent]}, policy)
        row = BudgetPeriod.new(budget: budget, user: @user, starts_on: window[:from], ends_on: window[:to], planned_amount: measured[:planned],
          carried_in: carried_in, spent: measured[:spent], carry_out: result[:carry], currency: currency_for(budget).first(3),
          unconverted_count: measured[:missing], status: "closed", closed_at: Time.current,
          overrides: override ? {"amount" => override.to_s("F")} : {})
        begin
          row.save!
          created << row
          consumed_overrides << window[:from] if override
          previous = row
        rescue ActiveRecord::RecordNotUnique
          previous = BudgetPeriod.find_by(budget_id: budget.id, starts_on: window[:from]) || previous
        end
      end
      if consumed_overrides.any?
        remaining = budget.method_inputs.fetch("period_overrides", {}).except(*consumed_overrides.map(&:iso8601))
        budget.update!(method_inputs: budget.method_inputs.merge("period_overrides" => remaining))
      end
      created
    end

    # Original plan vs later adjustments (§12): the earliest recorded plan snapshot and every change since.
    def plan_timeline(budget)
      revisions = budget.revisions.reorder(:id).to_a
      original = revisions.first&.snapshot&.dig("before").presence || revisions.first&.snapshot&.dig("after")
      {original: original, adjustments: revisions.map { |revision| BudgetRevision.describe(revision) }}
    end
  end
end
