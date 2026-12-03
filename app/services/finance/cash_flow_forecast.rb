require "bigdecimal"

module Finance
  class CashFlowForecast
    class InvalidScenario < StandardError; end
    ENGINES = %w[prophet chronos linear].freeze
    # Accounts whose balance is the tracked cash (same set as Fx::Portfolio's available funds).
    LIQUID_TYPES = %w[cash checking savings payment_app].freeze

    def initialize(user:, days: 30, income_adjustment: 0, expense_adjustment: 0, engine: nil, fx_snapshot: nil, excluded_income_ids: [])
      @user = user
      @fx_assumption = fx_snapshot
      @excluded_income_ids = excluded_income_ids
      default_engine = ENV["FORECAST_ENGINE"].presence_in(ENGINES) || "prophet"
      @engine = (engine.presence || default_engine).to_s
      raise InvalidScenario, I18n.t("billie.backend.choose_forecast_model") unless ENGINES.include?(@engine)

      @days = Integer(days.to_s, 10)
      @income_adjustment = BigDecimal(income_adjustment.to_s)
      @expense_adjustment = BigDecimal(expense_adjustment.to_s)
      unless @days.between?(1, 90) && [@income_adjustment, @expense_adjustment].all? { |value| value.finite? && value.between?(-100, 1000) }
        raise InvalidScenario, I18n.t("billie.backend.scenario_bounds")
      end
    rescue ArgumentError, TypeError
      raise InvalidScenario, I18n.t("billie.backend.invalid_scenario")
    end

    def self.linear_points(today, days, opening, daily_net)
      (0..days).map { |day| {date: today + day, balance: (opening + daily_net * day).round(2)} }
    end

    def to_h(sync_balance: true)
      today = @user.finance_today
      balance_summary = sync_balance ? BalanceSync.call(user: @user) : BalanceSync.summary(user: @user)
      profile = Profile.find_by(user_id: @user.id)
      balance = sync_balance ? (profile.current_balance if profile&.balance_available?) : profile&.displayed_balance(balance_summary)
      currency = Fx::Preferences.new(@user).read[:base_currency]
      sheet = @fx_assumption || Fx::Store.new.latest(on: today)
      @fx_cache_key = [currency, sheet&.id]
      @fx_values = Fx::LedgerValues.new(currency: currency, assumption_on: today, snapshot: sheet)
      multiple_units = @user.finance_bank_accounts.where.not(currency: profile&.currency || currency).exists? ||
        Fx::Portfolio::Pocket.where(bank_account: @user.finance_bank_accounts).exists?
      if multiple_units
        funds = Fx::Portfolio.new(user: @user, on: today).value(to: currency, snapshot: sheet)
        balance = funds[:available_funds]&.to_d
        balance_summary = balance_summary.merge(complete: !balance.nil? && funds[:liquid_balances_missing].to_i.zero?)
      elsif balance && profile && profile.currency != currency
        balance = Fx::Valuation.new(snapshot: sheet, on: today).convert(amount: balance, from: profile.currency, to: currency)[:converted_amount]&.to_d
      end
      balance_available = !balance.nil?
      balance_complete = balance_available && ((!multiple_units && profile&.manual_balance?) || balance_summary[:complete])
      current_balance = balance || BigDecimal(0)
      # Transactions already posted from a recurring rule are excluded from the statistical baseline
      # (linear average, Prophet, Chronos-2): their future occurrences are added back deterministically
      # below, from the schedule itself, instead of being double-counted through a smoothed average.
      #
      # Loan repayments: the interest / fee / escrow expenses (and principal transfer) of a repayment recorded through
      # the Financing Engine are excluded too when the loan's payments are projected by its active repayment rule
      # (Financing::LoanPayments#forecast_exclusion_ids). Only one entry of a repayment carries the rule occurrence;
      # without this the others would enter the average and the same payment would be counted twice.
      @loan_payment_ids = Financing::LoanPayments.new(@user, today: today).forecast_exclusion_ids
      transactions = baseline(Transaction.where(user_id: @user.id).included.where(booked_on: (today - 89)..today, recurring_rule_id: nil))
      first_date = transactions.minimum(:booked_on)
      # Historical average: normally the last 90 days up to today. If the data is stale (nothing in
      # those 90 days), use the 90 days ending at the latest transaction instead, so a gap with no
      # uploaded statements is never counted as zero income and spending.
      known = baseline(Transaction.where(user_id: @user.id).included.where(booked_on: ..today, recurring_rule_id: nil))
      last_known = known.maximum(:booked_on)
      # Whether there is any ledger history at all (for has_history/no_transactions/stale-history
      # messaging) still looks at every transaction, recurring-posted ones included: those rows are
      # real history, only excluded above from the statistical average itself.
      last_known_overall = Transaction.where(user_id: @user.id).included.where(booked_on: ..today).maximum(:booked_on)
      first_date_overall = Transaction.where(user_id: @user.id).included.where(booked_on: (today - 89)..today).minimum(:booked_on)
      window_end = (last_known && last_known >= today - 89) ? today : last_known
      avg_scope = window_end ? known.where(booked_on: (window_end - 89)..window_end) : known.none
      avg_first = avg_scope.minimum(:booked_on)
      history_days = avg_first ? (window_end - avg_first).to_i + 1 : 0
      income = @fx_values.sum(forecast_income(avg_scope))
      expenses = -@fx_values.sum(avg_scope.expense_kind)
      income_factor = 1 + @income_adjustment / 100
      expense_factor = 1 + @expense_adjustment / 100
      daily_income = history_days.positive? ? income / history_days * income_factor : BigDecimal(0)
      daily_expenses = history_days.positive? ? expenses / history_days * expense_factor : BigDecimal(0)
      daily_net = daily_income - daily_expenses
      points = balance_available ? self.class.linear_points(today, @days, current_balance, daily_net) : []
      method = :linear
      @model_notice = nil

      if @engine == "prophet" && (projection = prophet_projection(today))
        method = :prophet
        first_date = projection[:first_date]
        history_days = (today - first_date).to_i + 1
        days = projection[:rows].first(@days)
        daily_income = days.sum { |day| BigDecimal(day.income.to_s) } / @days * income_factor
        daily_expenses = days.sum { |day| BigDecimal(day.expenses.to_s) } / @days * expense_factor
        points = balance_available ? prophet_points(days, current_balance, today, income_factor, expense_factor) : []
      elsif @engine == "chronos" && (projection = chronos_projection(transactions, first_date, today, current_balance, balance_available, currency))
        method = :chronos
        # BillieForecast has already applied the scenario percentages and cent rounding.
        days = projection.fetch("points")
        daily_income = days.sum { |day| BigDecimal(day.fetch("income").to_s) } / @days
        daily_expenses = days.sum { |day| BigDecimal(day.fetch("expenses").to_s) } / @days
        points = [{date: today, balance: current_balance.round(2)}] + days.map do |day|
          {date: Date.iso8601(day.fetch("date")), balance: BigDecimal(day.fetch("balance").to_s)}
        end
        @model_notice = Array(projection["warnings"]).map { |warning| localized_model_warning(warning) }.join(" ").presence
      end

      recurring = recurring_projection(today: today, currency: currency, sheet: sheet, income_factor: income_factor, expense_factor: expense_factor)
      points = apply_recurring_projection(points, recurring[:deltas]) if points.any? && recurring[:deltas].any?

      assumptions = [
        I18n.t("billie.backend.forecast_balance_assumption"),
        I18n.t("billie.backend.forecast_snapshot_assumption"),
        (case method
         when :prophet
           I18n.t("billie.backend.forecast_prophet_assumption", days: history_days)
         when :chronos
           I18n.t("billie.backend.forecast_chronos_assumption", days: history_days)
         else
           I18n.t("billie.backend.forecast_average_assumption", days: history_days)
         end),
        I18n.t("billie.backend.forecast_exclusions"),
        I18n.t("billie.backend.forecast_adjustments", income: @income_adjustment.to_s("F"), expense: @expense_adjustment.to_s("F")),
        I18n.t("billie.backend.forecast_unknowns")
      ]
      evidence_warnings = []
      evidence_warnings << I18n.t("billie.fx.known_only") if @fx_values.missing_ids.any? || recurring[:unvalued_count].positive?
      assumptions << I18n.t("billie.backend.forecast_no_transactions") unless last_known_overall
      if method == :linear && last_known_overall && last_known_overall < today - 89
        assumptions << I18n.t("billie.backend.forecast_stale_history", date: I18n.l(last_known_overall, format: I18n.t("billie.helpers.date_format")))
      end
      assumptions << I18n.t("billie.backend.forecast_no_balance") unless balance_available
      evidence_warnings << I18n.t("billie.backend.forecast_partial_balance") if balance_available && !balance_complete
      assumptions << I18n.t("billie.backend.forecast_recurring_included", count: recurring[:included_count]) if recurring[:included_count].positive?
      evidence_warnings << I18n.t("billie.backend.forecast_recurring_unknown_excluded", count: recurring[:unknown_count]) if recurring[:unknown_count].positive?
      assumptions.concat(evidence_warnings)

      {
        currency: currency, fx_snapshot_id: sheet&.id, missing_valuations: @fx_values.missing_ids.size, unvalued_recurring_rules: recurring[:unvalued_count],
        current_balance: (current_balance if balance_available),
        projected_balance: points.last&.fetch(:balance),
        balance_available: balance_available,
        balance_complete: balance_complete, evidence_warnings: evidence_warnings,
        daily_income: daily_income.round(2),
        daily_expenses: daily_expenses.round(2),
        history_days: history_days,
        days: @days,
        has_history: last_known_overall.present? || first_date_overall.present?,
        method: method,
        requested_engine: @engine.to_sym,
        model_notice: @model_notice,
        income_adjustment: @income_adjustment,
        expense_adjustment: @expense_adjustment,
        points: points,
        assumptions: assumptions
      }
    end

    private

    # The statistical baseline without the entries of loan repayments the recurring projection already counts.
    def baseline(scope)
      ids = @loan_payment_ids || []
      ids.empty? ? scope : scope.where.not(id: ids)
    end

    # Opening balances use the original ledger. Only the forecast income inputs are filtered.
    def forecast_income(scope)
      scope.income_kind.where.not(id: @excluded_income_ids)
    end

    # Known future occurrences of the person's own active recurring rules, added deterministically on
    # top of whichever statistical method produced `points` (never a second forecasting engine). An
    # internal transfer rule is excluded outright: both legs already sit inside the one tracked balance,
    # so it nets to zero there and must not inflate projected income or expenses.
    #
    # Exception: a transfer from a liquid account to a loan account (a loan repayment rule, e.g. the one
    # My Loans creates) leaves the tracked cash balance, so it is projected as an outflow, once, at its
    # full amount and without the expense scenario factor (a contractual payment does not scale with
    # spending). Loan terms themselves are never projected: the rule is the only source of the payment
    # (docs/handoff/fixed-assets/REPAYMENTS.md). A credit-card payment rule stays excluded: the card's
    # purchases are already expenses in the statistical baseline, so its payment would count them twice.
    def recurring_projection(today:, currency:, sheet:, income_factor:, expense_factor:)
      deltas = Hash.new { BigDecimal(0) }
      included = 0
      unknown = 0
      unvalued = 0
      RecurringRule.where(user_id: @user.id, paused: false).find_each do |rule|
        next unless rule.schedule_status(today) == "active"
        kind = rule.kind
        repayment = (kind == "transfer") && liquid_to_loan?(rule)
        next unless %w[expense income].include?(kind) || repayment
        dates = occurrence_dates(rule, today)
        next if dates.empty?
        if rule.amount_kind == "unknown"
          unknown += 1
          next
        end
        amount = recurring_amount(rule)
        next unless amount
        template = rule.template.is_a?(Hash) ? rule.template : {}
        account = @user.finance_bank_accounts.find_by(id: template["account_id"])
        next unless account
        converted = (account.currency == currency) ? amount : Fx::Valuation.new(snapshot: sheet, on: today).convert(amount: amount, from: account.currency, to: currency)[:converted_amount]&.to_d
        unless converted
          unvalued += 1
          next
        end
        signed = if repayment then -converted
        elsif kind == "income" then converted * income_factor
        else -converted * expense_factor
        end
        included += 1
        dates.each { |date| deltas[[date, today].max] += signed }
      end
      {deltas: deltas, included_count: included, unknown_count: unknown, unvalued_count: unvalued}
    end

    def liquid_to_loan?(rule)
      template = rule.template.is_a?(Hash) ? rule.template : {}
      from = @user.finance_bank_accounts.find_by(id: template["account_id"])
      to = @user.finance_bank_accounts.find_by(id: template["to_account_id"])
      !!(from && to && LIQUID_TYPES.include?(from.account_type) && to.account_type == "loan")
    end

    # Occurrences within the forecast window that have no posted transaction yet: overdue-but-unposted
    # (due_dates) and still-future ones (upcoming, bounded to the window). RecurringRule#due_dates and
    # #upcoming already skip posted dates via next_on, so the existence check here is a defensive
    # second guard against ever double-adding a date that was in fact already posted.
    def occurrence_dates(rule, today)
      future = rule.upcoming(@days + 2, from: today + 1, through: today + @days)
      (rule.due_dates(today) + future).uniq.reject do |date|
        Transaction.where(user_id: @user.id, recurring_rule_id: rule.id, recurring_on: date).exists?
      end
    end

    # The midpoint of the estimated range for a variable/estimated amount, else the template's amount
    # (never coerced to zero when it cannot be parsed — the caller skips the occurrence instead). Mirrors
    # RecurringSummary#occurrence_amount's parsing, kept separate rather than shared to stay in scope.
    def recurring_amount(rule)
      template = rule.template.is_a?(Hash) ? rule.template : {}
      if %w[variable estimated].include?(rule.amount_kind)
        min = BigDecimal(template["estimated_min"].to_s, exception: false)
        max = BigDecimal(template["estimated_max"].to_s, exception: false)
        return (min + max) / 2 if min&.finite? && max&.finite?
      end
      value = BigDecimal(template["amount"].to_s, exception: false)
      value&.finite? ? value : nil
    end

    # The cumulative known-recurring delta as of each point's date, added to its balance (and its
    # band, for engines that project one) — the same point-in-time correction regardless of method.
    def apply_recurring_projection(points, deltas)
      sorted = deltas.keys.sort
      cumulative = BigDecimal(0)
      index = 0
      points.map do |point|
        while index < sorted.size && sorted[index] <= point[:date]
          cumulative += deltas[sorted[index]]
          index += 1
        end
        next point if cumulative.zero?
        adjusted = point.merge(balance: point[:balance] + cumulative)
        adjusted[:lower] = point[:lower] + cumulative if point.key?(:lower)
        adjusted[:upper] = point[:upper] + cumulative if point.key?(:upper)
        adjusted
      end
    end

    def localized_model_warning(warning)
      key = {
        "Fewer than 30 days of history; recurring monthly patterns may be missed." => "chronos_short_month",
        "Negative income or expense predictions were clipped to zero." => "chronos_clipped_predictions",
        "Average mode is active; this forecast was not produced by Chronos-2." => "chronos_average_active"
      }[warning]
      key ? I18n.t("billie.backend.#{key}") : warning
    end

    def prophet_projection(today)
      scope = baseline(Transaction.where(user_id: @user.id).included.where(booked_on: ..today, recurring_rule_id: nil))
      daily_income = @fx_values.grouped(forecast_income(scope), :booked_on)
      daily_expenses = @fx_values.grouped(scope.expense_kind, :booked_on).transform_values(&:-@)
      unless ProphetProjector.eligible?(daily_income, daily_expenses, today: today)
        @model_notice = I18n.t("billie.backend.prophet_short_history", history_days: ProphetProjector::MIN_HISTORY_DAYS, active_days: ProphetProjector::MIN_ACTIVE_DAYS)
        return
      end

      stamp = scope.pick(Arel.sql("COUNT(*)"), Arel.sql("MAX(updated_at)"))
      cache_key = ["finance/prophet/v2", @user.id, @fx_cache_key, today.iso8601, *stamp.map(&:to_s)]
      cache_key += ["exclude-income", Digest::SHA256.hexdigest(@excluded_income_ids.join(","))] if @excluded_income_ids.any?
      rows = ProphetProjector.new(daily_income: daily_income, daily_expenses: daily_expenses, today: today, cache_key: cache_key).call
      {rows: rows, first_date: (daily_income.keys + daily_expenses.keys).min}
    rescue => e
      Rails.logger.error("Prophet forecast failed, using historical average (#{e.class}).")
      @model_notice = I18n.t("billie.backend.prophet_unavailable")
      nil
    end

    def chronos_projection(transactions, first_date, today, current_balance, balance_available, currency)
      unless BillieForecastClient.configured?
        @model_notice = I18n.t("billie.backend.chronos_unavailable")
        return
      end
      unless balance_available
        @model_notice = I18n.t("billie.backend.chronos_no_balance")
        return
      end
      unless first_date
        @model_notice = I18n.t("billie.backend.chronos_no_history")
        return
      end
      if (today - first_date).to_i + 1 < 3
        @model_notice = I18n.t("billie.backend.chronos_short_history")
        return
      end

      income = @fx_values.grouped(forecast_income(transactions), :booked_on)
      expenses = @fx_values.grouped(transactions.expense_kind, :booked_on).transform_values(&:-@)
      history = (first_date..today).map do |day|
        {date: day.iso8601, income: income.fetch(day, BigDecimal(0)).to_s("F"),
         expenses: expenses.fetch(day, BigDecimal(0)).to_s("F")}
      end
      BillieForecastClient.new.call(history: history, starting_balance: current_balance,
        days: @days, currency: currency, income_adjustment: @income_adjustment,
        expense_adjustment: @expense_adjustment)
    rescue => error
      Rails.logger.error("Chronos-2 forecast failed, using historical average (#{error.class}).")
      @model_notice = I18n.t("billie.backend.chronos_unavailable")
      nil
    end

    def prophet_points(days, start_balance, today, income_factor, expense_factor)
      mid = low = high = start_balance
      points = [{date: today, balance: start_balance.round(2), lower: start_balance.round(2), upper: start_balance.round(2)}]
      days.each do |day|
        mid += BigDecimal((day.income * income_factor - day.expenses * expense_factor).to_s)
        # Pessimistic band: low income and high spending; optimistic band: the reverse.
        low += BigDecimal((day.income_lower * income_factor - day.expenses_upper * expense_factor).to_s)
        high += BigDecimal((day.income_upper * income_factor - day.expenses_lower * expense_factor).to_s)
        points << {date: day.date, balance: mid.round(2), lower: low.round(2), upper: high.round(2)}
      end
      points
    end
  end
end
