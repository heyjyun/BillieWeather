require "bigdecimal"

module Finance
  # Schedule-aware recurring income/expense/transfer totals for a period (Recurring & Bills page,
  # docs/architecture/recurring-bills-redesign.md §5). Never multiplies a monthly amount by 12: every
  # bucket is the sum of the ACTUAL occurrence dates a rule has within the window (respecting
  # start_on/end_on and interval), converted into the reporting currency. Transfers never count toward
  # income, expenses or net_cash_flow. A paused rule contributes nothing. net_cash_flow = income - expenses.
  class RecurringSummary
    PERIODS = %w[this_month next_month quarter annual custom].freeze

    def initialize(user)
      @user = user
    end

    def call(period:, from: nil, to: nil)
      from_date, to_date = bounds(period, from, to)
      sheet = Fx::Store.new.latest(on: @user.finance_today)
      reporting_currency = Fx::Preferences.new(@user).read[:base_currency]
      accounts = @user.finance_bank_accounts.index_by(&:id)
      buckets = {income: new_bucket, expenses: new_bucket, transfers: new_bucket}

      @user.finance_recurring_rules.where(paused: false).find_each do |rule|
        window_end = [to_date, rule.end_on].compact.min
        next if window_end < [from_date, rule.start_on].max
        if rule.occurrence_limit
          posted = rule.transactions.where.not(recurring_on: nil).distinct.pluck(:recurring_on)
          remaining = [rule.occurrence_limit - posted.size, 0].max
          planned = rule.upcoming(remaining, from: rule.next_on || rule.start_on, through: window_end)
          dates = (posted | planned).select { |date| date.between?(from_date, window_end) }
        else
          dates = Domain.occurrences(rule.start_on, window_end, rule.frequency, rule.interval, 5000).select { |d| d >= from_date }
        end
        next if dates.empty?

        t = rule.template
        kind = t["kind"]
        bucket_key = {"income" => :income, "expense" => :expenses, "transfer" => :transfers}[kind]
        next unless bucket_key
        account = accounts[t["account_id"].to_i]

        per_occurrence, estimated = occurrence_amount(t, rule)
        buckets[bucket_key][:estimated] ||= estimated
        next if per_occurrence.nil? || account.nil?

        converted = if account.currency == reporting_currency
          per_occurrence
        else
          result = Fx::Valuation.new(snapshot: sheet, on: @user.finance_today).convert(amount: per_occurrence, from: account.currency, to: reporting_currency)
          buckets[bucket_key][:estimated] = true if result[:converted_amount].nil? || result[:warnings].present?
          result[:converted_amount]&.to_d
        end
        next if converted.nil?

        buckets[bucket_key][:total] += converted.abs * dates.length
      end

      places = Fx::Registry::UNITS.fetch(reporting_currency, 2)
      {period: period.to_s, from: from_date.iso8601, to: to_date.iso8601, currency: reporting_currency,
       income: round_bucket(buckets[:income], places), expenses: round_bucket(buckets[:expenses], places), transfers: round_bucket(buckets[:transfers], places),
       net_cash_flow: {total: Fx::Registry.fixed((buckets[:income][:total] - buckets[:expenses][:total]).to_r, places),
                       estimated: buckets[:income][:estimated] || buckets[:expenses][:estimated]}}
    end

    private

    def new_bucket = {total: BigDecimal(0), estimated: false}

    # Fx::Registry.fixed expects a Rational (BigDecimal#round(half:) without an explicit ndigits returns
    # another BigDecimal, not an Integer, which corrupts fixed's divmod formatting).
    def round_bucket(bucket, places) = {total: Fx::Registry.fixed(bucket[:total].to_r, places), estimated: bucket[:estimated]}

    # [amount_for_one_occurrence, estimated?] or [nil, true] when there is genuinely nothing to total
    # (amount_kind "unknown" — never coerced to zero, just excluded and flagged).
    def occurrence_amount(template, rule)
      case rule.amount_kind
      when "unknown"
        [nil, true]
      when "estimated"
        min = BigDecimal(template["estimated_min"].to_s, exception: false)
        max = BigDecimal(template["estimated_max"].to_s, exception: false)
        if min&.finite? && max&.finite?
          [(min + max) / 2, true]
        else
          fallback = BigDecimal(template["amount"].to_s, exception: false)
          [(fallback&.finite? ? fallback : nil), true]
        end
      else
        value = BigDecimal(template["amount"].to_s, exception: false)
        [(value&.finite? ? value : nil), rule.amount_kind == "variable"]
      end
    end

    def bounds(period, from, to)
      today = @user.finance_today
      case period.to_s
      when "this_month"
        [Date.new(today.year, today.month, 1), Date.new(today.year, today.month, -1)]
      when "next_month"
        first = Date.new(today.year, today.month, 1) >> 1
        [first, first.end_of_month]
      when "quarter"
        [today, today >> 3]
      when "annual"
        [today, today >> 12]
      when "custom"
        [Date.iso8601(from.to_s), Date.iso8601(to.to_s)]
      else
        raise ArgumentError, "unknown_period"
      end
    end
  end
end
