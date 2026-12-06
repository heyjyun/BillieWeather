require "bigdecimal"
require "date"

module Finance
  # The eight budgeting methods (spec §6.1-6.8), each with its own inputs, validation and status —
  # the Ruby mirror of packages/finance-core/src/budget/methods/*.ts, kept identical by the shared
  # parity cases in packages/finance-core/test/fixtures/budget-methods.json (run by both suites).
  #
  # Amounts in and out are BigDecimal in major units (dollars), like Finance::Budget#amount; inside,
  # every calculation runs on Integer cents (Ruby Integers are arbitrary precision, the TS side uses
  # BigInt), so both platforms round identically: half away from zero, largest remainder for splits.
  # Ratios are Integer basis points. Pure functions over plain hashes — no ActiveRecord, no I/O.
  module BudgetMethods
    module_function

    LEVELS = %w[on_track approaching_limit overspent forecast_overspend insufficient_data goal_achieved funding_shortfall].freeze
    MONEY_LIMIT = 10**15 # cents
    MIN_FORECAST_DAYS = 3

    # ---------------------------------------------------------------------------- common arithmetic

    def cents(amount)
      return nil if amount.nil?
      (BigDecimal(amount.to_s) * 100).round(0, BigDecimal::ROUND_HALF_UP).to_i
    end

    def money(cents_value)
      cents_value.nil? ? nil : BigDecimal(cents_value) / 100
    end

    def money_amount?(amount)
      return false unless amount.is_a?(Numeric)
      value = BigDecimal(amount.to_s)
      value.finite? && (value * 100).frac.zero? && (value * 100).abs < MONEY_LIMIT
    end

    def non_negative_money?(amount) = money_amount?(amount) && amount >= 0

    def issue(code, label = nil, severity = "error") = {code: code, label: label, severity: severity}

    def errors?(issues) = issues.any? { |entry| entry[:severity] == "error" }

    def mul_div_round(a, b, d)
      raise ZeroDivisionError if d.zero?
      numerator = a * b
      denominator = d
      numerator, denominator = -numerator, -denominator if denominator.negative?
      quotient = (numerator.abs * 2 + denominator) / (2 * denominator)
      numerator.negative? ? -quotient : quotient
    end

    def mul_div_trunc(a, b, d)
      numerator = a * b
      quotient = numerator.abs / d.abs
      (numerator.negative? ^ d.negative?) ? -quotient : quotient
    end

    def div_ceil(n, d) = (n + d - 1) / d

    def basis_points_of(part_cents, whole_cents)
      whole_cents.positive? ? mul_div_trunc(part_cents, 10_000, whole_cents) : nil
    end

    def progress_days(progress)
      [progress.fetch(:elapsed_days).to_i, progress.fetch(:total_days).to_i]
    end

    # Returns cents; public wrapper below converts to money.
    def pace_forecast_cents(actual, planned, progress)
      elapsed, total = progress_days(progress)
      if !total.positive? || elapsed <= 0 || elapsed < [MIN_FORECAST_DAYS, total].min
        return {reliable: false, forecast: nil, forecast_variance: nil}
      end
      forecast = (elapsed >= total) ? actual : mul_div_round(actual, total, elapsed)
      {reliable: true, forecast: forecast, forecast_variance: forecast - planned}
    end

    def forecast_money(forecast)
      {reliable: forecast[:reliable], forecast: money(forecast[:forecast]), forecast_variance: money(forecast[:forecast_variance])}
    end

    def pace_forecast(actual:, planned:, progress:)
      forecast_money(pace_forecast_cents(cents(actual), cents(planned), progress))
    end

    def spending_level(actual, planned, alert_percent, forecast, missing = 0)
      if planned <= 0
        return "overspent" if actual.positive?
        return missing.positive? ? "insufficient_data" : "on_track"
      end
      return "overspent" if actual > planned
      return "approaching_limit" if actual * 100 >= planned * alert_percent.to_i
      return "forecast_overspend" if forecast[:reliable] && forecast[:forecast] && forecast[:forecast] > planned
      return "insufficient_data" if missing.positive?
      "on_track"
    end

    def label_issues(labels)
      seen = Set.new
      labels.each_with_object([]) do |label, issues|
        if !label.is_a?(String) || label.strip.empty? || label != label.strip || label.length > 100
          issues << issue("invalid_label", label.is_a?(String) ? label : nil)
        elsif seen.include?(label.downcase)
          issues << issue("duplicate_label", label)
        end
        seen << label.to_s.downcase
      end
    end

    # Parent/child categories must not duplicate spending (§8).
    def category_overlap_issues(lines)
      issues = []
      categories = {}
      lines.each do |line|
        next if line[:category].blank?
        key = line[:category].downcase
        issues << issue("duplicate_category", line[:label]) if categories.key?(key)
        categories[key] = line[:label]
      end
      lines.each do |line|
        next if line[:category].blank?
        issues << issue("overlapping_categories", line[:label]) if Array(line[:ancestors]).any? { |ancestor| categories.key?(ancestor.downcase) }
      end
      issues
    end

    def iso_day?(value)
      return true if value.is_a?(Date)
      value.is_a?(String) && value.match?(/\A\d{4}-\d{2}-\d{2}\z/) && Date.iso8601(value) && true
    rescue Date::Error
      false
    end

    def to_date(value) = value.is_a?(Date) ? value : Date.iso8601(value)

    def months_ceil(from, to)
      months = (to.year - from.year) * 12 + (to.month - from.month)
      months += 1 if to.day > from.day
      months
    end

    # ------------------------------------------------------------------ 6.6 Simple spending limit

    def validate_spending_limit(limit:, alert_percent:, **)
      issues = []
      issues << issue("invalid_limit") unless money_amount?(limit) && limit.positive?
      issues << issue("invalid_alert_percent") unless alert_percent.is_a?(Integer) && alert_percent.between?(1, 100)
      issues
    end

    def spending_limit_status(input)
      limit, actual = cents(input.fetch(:limit)), cents(input.fetch(:actual))
      alert = input.fetch(:alert_percent)
      progress = input.fetch(:progress)
      forecast = pace_forecast_cents(actual, limit, progress)
      remaining = limit - actual
      elapsed, total = progress_days(progress)
      days_left = [0, total - [0, elapsed].max].max
      level = spending_level(actual, limit, alert, forecast, input.fetch(:missing_valuations, 0))
      {
        method: "simple", limit: money(limit), actual: money(actual), remaining: money(remaining),
        used_basis_points: basis_points_of(actual, limit), alert_percent: alert,
        alert_triggered: %w[approaching_limit overspent].include?(level), level: level, forecast: forecast_money(forecast),
        days_left: days_left, daily_allowance: days_left.positive? ? money([0, remaining].max / days_left) : nil,
        issues: validate_spending_limit(limit: input.fetch(:limit), alert_percent: alert)
      }
    end

    # ------------------------------------------------------------------ 6.1 Category-based

    def validate_category_lines(total, lines)
      issues = label_issues(lines.map { |line| line[:label] })
      lines.each do |line|
        issues << issue("missing_category", line[:label], "warning") if line[:category].blank? # manual line: shown, not blocking
        issues << issue("invalid_amount", line[:label]) unless non_negative_money?(line[:planned])
      end
      issues.concat(category_overlap_issues(lines))
      issues << issue("over_allocated") if lines.sum { |line| cents(line[:planned]) } > cents(total)
      issues
    end

    def category_plan(input)
      total = cents(input.fetch(:total))
      alert = input.fetch(:alert_percent)
      progress = input.fetch(:progress)
      missing = input.fetch(:missing_valuations, 0)
      lines = input.fetch(:lines).map do |line|
        planned, actual = cents(line.fetch(:planned)), cents(line.fetch(:actual))
        forecast = pace_forecast_cents(actual, planned, progress)
        {label: line[:label], category: line[:category], planned: money(planned), actual: money(actual), remaining: money(planned - actual),
         variance: money(actual - planned), used_basis_points: basis_points_of(actual, planned),
         level: spending_level(actual, planned, alert, forecast, missing), forecast: forecast_money(forecast)}
      end
      planned = input.fetch(:lines).sum { |line| cents(line.fetch(:planned)) }
      unplanned = cents(input.fetch(:unplanned_actual, nil) || 0)
      actual = input.fetch(:lines).sum { |line| cents(line.fetch(:actual)) } + unplanned
      forecast = pace_forecast_cents(actual, total, progress)
      issues = validate_category_lines(input.fetch(:total), input.fetch(:lines))
      issues << issue("unallocated_remaining", nil, "warning") if planned < total
      issues << issue("unplanned_spending", nil, "warning") if unplanned.positive?
      {
        method: "category", total: money(total), planned: money(planned), unallocated: money(total - planned), actual: money(actual),
        unplanned_actual: money(unplanned), remaining: money(total - actual), level: spending_level(actual, total, alert, forecast, missing),
        forecast: forecast_money(forecast), lines: lines, issues: issues
      }
    end

    # ------------------------------------------------------------------ 6.2 Envelope

    def validate_envelopes(funding, envelopes)
      issues = label_issues(envelopes.map { |envelope| envelope[:label] })
      envelopes.each do |envelope|
        issues << issue("invalid_amount", envelope[:label]) unless non_negative_money?(envelope[:allocated])
        issues << issue("invalid_rollover", envelope[:label]) unless money_amount?(envelope.fetch(:rollover, 0.to_d))
      end
      issues.concat(category_overlap_issues(envelopes.map { |envelope| {label: envelope[:label], category: envelope[:category], ancestors: envelope[:ancestors]} }))
      issues << issue("over_assigned") if envelopes.sum { |envelope| cents(envelope[:allocated]) } > cents(funding)
      issues
    end

    def envelope_line(envelope, alert)
      allocated, rollover, spent = cents(envelope.fetch(:allocated)), cents(envelope.fetch(:rollover, 0)), cents(envelope.fetch(:spent))
      available = allocated + rollover
      remaining = available - spent
      overspent = remaining.negative?
      approaching = available.positive? && spent * 100 >= available * alert
      {label: envelope[:label], category: envelope[:category], allocated: money(allocated), rollover: money(rollover), available: money(available),
       spent: money(spent), remaining: money(remaining), overspent: overspent, used_basis_points: basis_points_of(spent, available),
       level: if overspent
                "overspent"
              else
                (approaching ? "approaching_limit" : "on_track")
              end}
    end

    def envelope_plan(input)
      funding = cents(input.fetch(:funding))
      alert = input.fetch(:alert_percent)
      envelopes = input.fetch(:envelopes).map { |envelope| envelope_line(envelope, alert) }
      assigned = input.fetch(:envelopes).sum { |envelope| cents(envelope.fetch(:allocated)) }
      overspent = envelopes.select { |envelope| envelope[:overspent] }
      issues = validate_envelopes(input.fetch(:funding), input.fetch(:envelopes))
      issues << issue("unassigned_remaining", nil, "warning") if assigned < funding
      overspent.each { |envelope| issues << issue("envelope_overspent", envelope[:label], "warning") }
      total = ->(key) { money(envelopes.sum { |envelope| cents(envelope[key]) }) }
      {
        method: "envelope", funding: money(funding), assigned: money(assigned), unassigned: money(funding - assigned),
        rollover: total.call(:rollover), available: total.call(:available), spent: total.call(:spent), remaining: total.call(:remaining),
        overspent: money(-overspent.sum { |envelope| cents(envelope[:remaining]) }), overspent_labels: overspent.map { |envelope| envelope[:label] },
        level: if overspent.any?
                 "overspent"
               elsif envelopes.any? { |envelope| envelope[:level] == "approaching_limit" }
                 "approaching_limit"
               else
                 "on_track"
               end,
        envelopes: envelopes, issues: issues
      }
    end

    # Reallocation between envelopes; never a transaction. Only unspent, assigned money can move.
    def move_envelope_funds(envelopes, move)
      amount = move.fetch(:amount)
      return {ok: false, code: "invalid_amount"} unless money_amount?(amount) && amount.positive?
      return {ok: false, code: "same_envelope"} if move.fetch(:from_label) == move.fetch(:to_label)
      source = envelopes.find { |envelope| envelope[:label] == move[:from_label] }
      target = envelopes.find { |envelope| envelope[:label] == move[:to_label] }
      return {ok: false, code: "unknown_envelope"} unless source && target
      source_remaining = source[:allocated] + source.fetch(:rollover, 0.to_d) - source.fetch(:spent, 0.to_d)
      return {ok: false, code: "insufficient_envelope_balance"} if amount > source[:allocated] || amount > source_remaining
      moved = envelopes.map do |envelope|
        if envelope.equal?(source) then envelope.merge(allocated: envelope[:allocated] - amount)
        elsif envelope.equal?(target) then envelope.merge(allocated: envelope[:allocated] + amount)
        else envelope
        end
      end
      {ok: true, envelopes: moved}
    end

    def cover_overspend_amount(source, target)
      shortfall = [0.to_d, target[:spent] - target[:allocated] - target.fetch(:rollover, 0.to_d)].max
      movable = [0.to_d, [source[:allocated], source[:allocated] + source.fetch(:rollover, 0.to_d) - source[:spent]].min].max
      [shortfall, movable].min
    end

    def next_envelope_rollover(envelope, carry_overspending)
      remaining = envelope[:allocated] + envelope.fetch(:rollover, 0.to_d) - envelope[:spent]
      (remaining >= 0 || carry_overspending) ? remaining : 0.to_d
    end

    # ------------------------------------------------------------------ 6.3 Percentage-based

    PERCENTAGE_GROUPS = %w[needs wants savings debt custom].freeze
    PERCENTAGE_BASES = %w[amount income expected_revenue].freeze
    FIFTY_THIRTY_TWENTY = [
      {label: "Needs", basis_points: 5000, group: "needs"},
      {label: "Wants", basis_points: 3000, group: "wants"},
      {label: "Savings", basis_points: 2000, group: "savings"}
    ].freeze

    def validate_percentage_lines(lines)
      issues = label_issues(lines.map { |line| line[:label] })
      lines.each do |line|
        bp = line[:basis_points]
        issues << issue("invalid_share", line[:label]) unless bp.is_a?(Integer) && bp.positive? && bp <= 10_000
        issues << issue("invalid_group", line[:label]) if line.key?(:group) && !line[:group].nil? && !PERCENTAGE_GROUPS.include?(line[:group])
      end
      issues << issue("over_100_percent") if lines.sum { |line| line[:basis_points].to_i } > 10_000
      issues
    end

    # Largest-remainder split in cents; ties go to the earlier line.
    def split_by_shares(basis_cents, shares, unit = 1)
      scale = 10_000 * unit
      allocated_units = (basis_cents * shares.sum * 2 + scale) / (2 * scale)
      floors = shares.map { |share| (basis_cents * share) / scale }
      order = shares.each_with_index.map { |share, index| [index, (basis_cents * share) % scale] }
        .sort_by { |index, remainder| [-remainder, index] }
      extra = allocated_units - floors.sum
      units = floors.dup
      order.each do |index, _|
        break if extra <= 0
        units[index] += 1
        extra -= 1
      end
      {lines: units.map { |value| value * unit }, allocated: allocated_units * unit}
    end

    def percentage_plan_exact(input)
      lines_in = input.fetch(:lines)
      allocated_bp = lines_in.sum { |line| line[:basis_points].to_i }
      issues = validate_percentage_lines(lines_in)
      basis = cents(input[:basis])
      if basis.nil?
        issues << issue("basis_unavailable", nil, "warning")
      elsif basis.negative?
        issues << issue("invalid_basis")
      end
      split = (basis && !basis.negative?) ? split_by_shares(basis, lines_in.map { |line| line[:basis_points].to_i }, cents(input[:unit]) || 1) : nil
      lines = lines_in.each_with_index.map do |line, index|
        planned = split && split[:lines][index]
        actual = cents(line[:actual])
        {label: line[:label], basis_points: line[:basis_points], group: line[:group] || "custom", category: line[:category],
         planned: money(planned), actual: money(actual), actual_basis_points: (actual && basis) ? basis_points_of(actual, basis) : nil,
         variance: (actual && planned) ? money(actual - planned) : nil}
      end
      group_totals = nil
      if split
        group_totals = PERCENTAGE_GROUPS.to_h { |group| [group, 0] }
        lines.each { |line| group_totals[line[:group]] += cents(line[:planned]) || 0 }
        group_totals = group_totals.transform_values { |value| money(value) }
      end
      issues << issue("unallocated_share", nil, "warning") if allocated_bp < 10_000
      {
        method: "percentage", basis: money(basis), basis_source: input.fetch(:basis_source), allocated_basis_points: allocated_bp,
        unallocated_basis_points: 10_000 - allocated_bp, allocated: split ? money(split[:allocated]) : nil,
        unallocated: (split && basis) ? money(basis - split[:allocated]) : nil, complete: allocated_bp == 10_000, valid: allocated_bp <= 10_000,
        group_totals: group_totals, lines: lines, issues: issues
      }
    end

    # ------------------------------------------------------------------ 6.4 Zero-based

    ZERO_BASED_KINDS = %w[spending savings debt reserve].freeze

    def validate_zero_based_lines(available, lines)
      issues = label_issues(lines.map { |line| line[:label] })
      lines.each do |line|
        issues << issue("invalid_kind", line[:label]) unless ZERO_BASED_KINDS.include?(line[:kind])
        issues << issue("invalid_amount", line[:label]) unless non_negative_money?(line[:planned])
      end
      issues << issue("over_allocated") if lines.sum { |line| cents(line[:planned]) } > cents(available)
      issues
    end

    def zero_based_activation_issues(available, lines)
      issues = validate_zero_based_lines(available, lines)
      issues << issue("not_balanced") if lines.empty? || lines.sum { |line| cents(line[:planned]) } != cents(available)
      issues
    end

    def zero_based_plan(input)
      available = cents(input.fetch(:available))
      alert = input.fetch(:alert_percent)
      progress = input.fetch(:progress)
      elapsed, total = progress_days(progress)
      ended = total.positive? && elapsed >= total
      lines = input.fetch(:lines).map do |line|
        planned, actual = cents(line.fetch(:planned)), cents(line[:actual])
        level = if actual.nil? then "insufficient_data"
        elsif line[:kind] == "spending" then spending_level(actual, planned, alert, pace_forecast_cents(actual, planned, progress))
        elsif actual >= planned then "goal_achieved"
        elsif ended then "funding_shortfall"
        else "on_track"
        end
        {label: line[:label], kind: line[:kind], planned: money(planned), actual: money(actual), remaining: actual.nil? ? nil : money(planned - actual),
         used_basis_points: actual.nil? ? nil : basis_points_of(actual, planned), level: level}
      end
      allocated = input.fetch(:lines).sum { |line| cents(line.fetch(:planned)) }
      by_kind = ZERO_BASED_KINDS.to_h { |kind| [kind, 0] }
      input.fetch(:lines).each { |line| by_kind[line[:kind]] += cents(line[:planned]) if by_kind.key?(line[:kind]) }
      issues = validate_zero_based_lines(input.fetch(:available), input.fetch(:lines))
      balanced = input.fetch(:lines).any? && allocated == available
      issues << issue("unallocated_remaining", nil, "warning") if !balanced && allocated < available
      {
        method: "zero_based", available: money(available), allocated: money(allocated), unallocated: money(available - allocated),
        by_kind: by_kind.transform_values { |value| money(value) }, balanced: balanced, ready_to_activate: balanced && !errors?(issues),
        spending_actual: money(input.fetch(:lines).select { |line| line[:kind] == "spending" }.sum { |line| cents(line[:actual]) || 0 }),
        lines: lines, issues: issues
      }
    end

    # ------------------------------------------------------------------ 6.5 Goal-based

    GOAL_FREQUENCIES = %w[weekly biweekly monthly].freeze

    def validate_goal(input)
      issues = []
      target = input[:target]
      issues << issue("invalid_target") unless money_amount?(target) && target.positive?
      issues << issue("invalid_date") unless input[:target_date].nil? || iso_day?(input[:target_date])
      issues << issue("invalid_frequency") unless input[:frequency].nil? || GOAL_FREQUENCIES.include?(input[:frequency])
      planned = input[:planned_contribution]
      issues << issue("invalid_contribution") unless planned.nil? || (money_amount?(planned) && planned.positive?)
      baseline = input.fetch(:baseline, 0.to_d)
      issues << issue("invalid_amount") unless money_amount?(baseline) && baseline >= 0
      Array(input[:contributions]).each do |entry|
        issues << issue("invalid_contribution") unless iso_day?(entry[:on]) && money_amount?(entry[:amount]) && entry[:amount].nonzero?
      end
      issues
    end

    def goal_periods_remaining(as_of, target_date, frequency)
      days = (target_date - as_of).to_i
      return 0 unless days.positive?
      return [1, months_ceil(as_of, target_date)].max if frequency == "monthly"
      div_ceil(days, (frequency == "weekly") ? 7 : 14)
    end

    def add_goal_periods(as_of, frequency, periods)
      if frequency == "monthly"
        as_of >> periods
      else
        as_of + periods * ((frequency == "weekly") ? 7 : 14)
      end
    end

    def goal_plan(input)
      frequency = input[:frequency] || "monthly"
      as_of = to_date(input.fetch(:as_of))
      target_date = input[:target_date] && to_date(input[:target_date])
      target = cents(input.fetch(:target))
      contributions = Array(input[:contributions]).map { |entry| [to_date(entry[:on]), cents(entry[:amount])] }
      scheduled = contributions.select { |on, _| on > as_of }.sum { |_, amount| amount }
      current = cents(input.fetch(:baseline, 0)) + contributions.select { |on, _| on <= as_of }.sum { |_, amount| amount }
      remaining = [0, target - current].max
      achieved = target.positive? && current >= target
      progress_bp = target.positive? ? mul_div_trunc(current, 10_000, target).clamp(0, 10_000) : 0
      overdue = !achieved && !target_date.nil? && target_date < as_of
      periods = required = nil
      if target_date && !achieved
        periods = goal_periods_remaining(as_of, target_date, frequency)
        required = periods.positive? ? div_ceil(remaining, periods) : remaining
      end
      planned = cents(input[:planned_contribution])
      estimated = if achieved then as_of
      elsif planned&.positive? then add_goal_periods(as_of, frequency, div_ceil(remaining, planned))
      end
      on_track = if achieved then true
      elsif required.nil? || planned.nil? then nil
      else !overdue && planned >= required
      end
      level = if achieved then "goal_achieved"
      elsif overdue || on_track == false then "funding_shortfall"
      else "on_track"
      end
      {
        method: "goal", target: money(target), current: money(current), remaining: money(remaining), progress_basis_points: progress_bp,
        achieved: achieved, target_date: target_date, overdue: overdue, frequency: frequency, periods_remaining: periods,
        required_contribution: money(required), planned_contribution: money(planned), scheduled: money(scheduled),
        estimated_completion_date: estimated, on_track: on_track, level: level, issues: validate_goal(input)
      }
    end

    # ------------------------------------------------------------------ 6.7 Revenue & expense

    REVENUE_EXPENSE_FIELDS = %w[expected_revenue cost_of_goods fixed_operating_expenses variable_operating_expenses
      tax_reserve capital_expenditures financing_obligations owner_distributions cash_reserve].freeze

    # Named lines (§6.6/§6.7/§8) breaking the planned revenue/expense totals down further, e.g. "Salary"
    # within expected_revenue or "Rent" within the operating expense fields; optional, additive to the
    # required P&L totals above, each with its own actual-vs-planned when it has a category.
    REVENUE_EXPENSE_LINE_KINDS = %w[revenue expense].freeze

    def validate_revenue_expense(planned)
      planned = planned.transform_keys(&:to_s)
      issues = REVENUE_EXPENSE_FIELDS.filter_map { |key| issue("invalid_amount", key) unless non_negative_money?(planned.fetch(key, 0.to_d)) }
      issues << issue("missing_revenue", "expected_revenue", "warning") unless planned.fetch("expected_revenue", 0.to_d).positive?
      issues
    end

    def validate_revenue_expense_lines(lines)
      issues = label_issues(lines.map { |line| line[:label] })
      lines.each do |line|
        issues << issue("invalid_line_kind", line[:label]) unless REVENUE_EXPENSE_LINE_KINDS.include?(line[:kind])
        issues << issue("missing_category", line[:label], "warning") if line[:category].blank? # manual line: shown, not blocking
        issues << issue("invalid_amount", line[:label]) unless non_negative_money?(line[:planned])
      end
      issues.concat(category_overlap_issues(lines))
      issues
    end

    def revenue_expense_planned_cents(planned)
      lines = REVENUE_EXPENSE_FIELDS.to_h { |key| [key, cents(planned.transform_keys(&:to_s).fetch(key, 0))] }
      gross = lines["expected_revenue"] - lines["cost_of_goods"]
      operating = lines["fixed_operating_expenses"] + lines["variable_operating_expenses"]
      profit = gross - operating
      non_operating = lines.values_at("tax_reserve", "capital_expenditures", "financing_obligations", "owner_distributions", "cash_reserve").sum
      {revenue: lines["expected_revenue"], gross_profit: gross, operating_expenses: operating, operating_outflows: lines["cost_of_goods"] + operating,
       operating_profit: profit, operating_margin_basis_points: lines["expected_revenue"].positive? ? mul_div_round(profit, 10_000, lines["expected_revenue"]) : nil,
       non_operating_outflows: non_operating, net_cash_impact: profit - non_operating}
    end

    def revenue_expense_plan(input)
      planned = revenue_expense_planned_cents(input.fetch(:planned))
      progress = input.fetch(:progress)
      revenue, expenses = cents(input[:actual_revenue]), cents(input[:actual_expenses])
      unreliable = {reliable: false, forecast: nil, forecast_variance: nil}
      revenue_forecast = revenue.nil? ? unreliable : pace_forecast_cents(revenue, planned[:revenue], progress)
      expense_forecast = expenses.nil? ? unreliable : pace_forecast_cents(expenses, planned[:operating_outflows], progress)
      level = if revenue.nil? || expenses.nil? then "insufficient_data"
      elsif expenses > planned[:operating_outflows] then "overspent"
      elsif expense_forecast[:reliable] && expense_forecast[:forecast] > planned[:operating_outflows] then "forecast_overspend"
      elsif revenue_forecast[:reliable] && revenue_forecast[:forecast] < planned[:revenue] then "funding_shortfall"
      elsif input.fetch(:missing_valuations, 0).positive? then "insufficient_data"
      else "on_track"
      end
      result = (revenue && expenses) ? revenue - expenses : nil
      raw_lines = input.fetch(:lines, [])
      lines = raw_lines.map do |line|
        line_planned, line_actual = cents(line.fetch(:planned)), cents(line[:actual])
        {label: line[:label], kind: line[:kind], category: line[:category], planned: money(line_planned),
         actual: line_actual.nil? ? nil : money(line_actual), variance: line_actual.nil? ? nil : money(line_actual - line_planned)}
      end
      {
        method: "revenue_expense",
        planned: planned.to_h { |key, value| [key, (key == :operating_margin_basis_points) ? value : money(value)] },
        actual_revenue: money(revenue), actual_expenses: money(expenses), actual_operating_result: money(result),
        revenue_variance: revenue && money(revenue - planned[:revenue]), expense_variance: expenses && money(expenses - planned[:operating_outflows]),
        operating_result_variance: result && money(result - planned[:operating_profit]),
        revenue_forecast: forecast_money(revenue_forecast), expense_forecast: forecast_money(expense_forecast),
        lines: lines,
        level: level, issues: validate_revenue_expense(input.fetch(:planned)) + validate_revenue_expense_lines(raw_lines)
      }
    end

    # ------------------------------------------------------------------ 6.8 Custom / hybrid
    # Compatibility rules: see packages/finance-core/src/budget/methods/hybrid.ts (same table).

    HYBRID_COMPONENTS = %w[category envelope percentage zero_based goal simple revenue_expense].freeze
    LIMIT_WINDOWS = %w[day week period].freeze
    COMPATIBLE = Set.new(%w[category+goal category+simple envelope+percentage envelope+goal envelope+simple
      goal+percentage percentage+revenue_expense goal+revenue_expense goal+simple]).freeze
    SEVERITY = %w[overspent forecast_overspend funding_shortfall approaching_limit insufficient_data on_track goal_achieved].freeze

    def pair_key(a, b) = [a, b].sort.join("+")

    def validate_hybrid_components(components)
      issues = []
      seen = []
      Array(components).each do |component|
        if !HYBRID_COMPONENTS.include?(component)
          issues << issue("unknown_component", component.to_s)
        elsif seen.include?(component)
          issues << issue("duplicate_component", component)
        end
        seen << component unless seen.include?(component)
      end
      unique = seen.select { |component| HYBRID_COMPONENTS.include?(component) }
      issues << issue("too_few_components") if unique.size < 2
      issues << issue("multiple_allocation_bases") if (unique & %w[category envelope zero_based]).size > 1
      unique.combination(2).each { |a, b| issues << issue("incompatible_components", pair_key(a, b)) unless COMPATIBLE.include?(pair_key(a, b)) }
      issues
    end

    def worst_level(levels)
      return "insufficient_data" if levels.empty?
      levels.min_by { |level| SEVERITY.index(level) }
    end

    def hybrid_plan(input)
      components = Array(input.fetch(:components))
      has = ->(component) { components.include?(component) }
      issues = validate_hybrid_components(components)
      missing = input.fetch(:missing_valuations, 0)
      progress = input.fetch(:progress)
      total = input.fetch(:total)

      revenue_expense = if has.call("revenue_expense") && input[:revenue_expense]
        revenue_expense_plan(input[:revenue_expense].merge(progress: progress, missing_valuations: missing))
      end

      percentage = nil
      if has.call("percentage") && input[:percentage]
        basis = if has.call("revenue_expense") && revenue_expense
          {basis: revenue_expense[:planned][:revenue], basis_source: "expected_revenue"}
        elsif has.call("envelope")
          {basis: total, basis_source: "amount"}
        else
          input[:percentage].slice(:basis, :basis_source)
        end
        percentage = percentage_plan_exact(input[:percentage].merge(basis))
      end

      envelope = nil
      if has.call("envelope") && input[:envelope]
        envelopes = input[:envelope].fetch(:envelopes)
        if percentage
          by_label = envelopes.index_by { |entry| entry[:label] }
          envelopes.each { |entry| issues << issue("unfunded_envelope", entry[:label]) unless percentage[:lines].any? { |line| line[:label] == entry[:label] } }
          envelopes = percentage[:lines].map do |line|
            existing = by_label[line[:label]] || {}
            {label: line[:label], category: existing[:category] || line[:category], ancestors: existing[:ancestors], allocated: line[:planned] || 0.to_d,
             rollover: existing.fetch(:rollover, 0.to_d), spent: existing.fetch(:spent, 0.to_d)}
          end
        end
        envelope = envelope_plan(funding: total, envelopes: envelopes, alert_percent: input.fetch(:alert_percent))
      end

      category = if has.call("category") && input[:category]
        category_plan(total: total, lines: input[:category].fetch(:lines), unplanned_actual: input[:category][:unplanned_actual],
          alert_percent: input.fetch(:alert_percent), progress: progress, missing_valuations: missing)
      end
      goal = goal_plan(input[:goal]) if has.call("goal") && input[:goal]

      limit = nil
      if has.call("simple") && input[:limit]
        limit = spending_limit_status(limit: input[:limit].fetch(:amount), actual: input[:limit].fetch(:actual), alert_percent: input.fetch(:alert_percent),
          progress: input[:limit].fetch(:progress), missing_valuations: missing).merge(window: input[:limit].fetch(:window))
        issues << issue("limit_exceeds_budget") if input[:limit][:amount] > total
      end

      committed = nil
      allocated = category ? category[:planned] : envelope&.dig(:assigned)
      if allocated
        committed = allocated + (goal&.dig(:planned_contribution) || 0.to_d)
        issues << issue("contradictory_allocation") if goal && committed > total
      end

      sections = [category, envelope, goal, limit, revenue_expense].compact
      sections.each { |section| issues.concat(section[:issues]) }
      issues.concat(percentage[:issues]) if percentage
      {
        method: "hybrid", components: components, category: category, envelope: envelope, percentage: percentage, goal: goal,
        limit: limit, revenue_expense: revenue_expense, committed: committed, level: worst_level(sections.map { |section| section[:level] }), issues: issues
      }
    end
  end
end
