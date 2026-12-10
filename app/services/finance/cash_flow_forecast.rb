require "bigdecimal"

module Finance
  class CashFlowForecast
    class InvalidScenario < StandardError; end
    ENGINES = %w[prophet chronos linear].freeze
    # Accounts whose balance is the tracked cash (same set as Fx::Portfolio's available funds).
    LIQUID_TYPES = %w[cash checking savings payment_app].freeze
    # Bumping it orphans old entries; Finance::DataDeletion clears every namespace it lists.
    PROPHET_CACHE_NAMESPACE = "finance/prophet/v2"

    # fold_expected_collections: opt-in only (default false). Turned on by the Forecast page's primary
    # view and by .canonical (the same view, read by Ask Billie, BillieCommand and Next Step).
    # When true, probability-weighted expected receivable collections from
    # Finance::Receivables::ExpectedCollectionsProvider (the agreed Receivables<->Forecast seam) are
    # added directly into the projected balance, the same way a known recurring rule occurrence is —
    # not just shown as a side annotation. The Scenario Analysis tab never turns it on, so
    # Finance::Receivables::ForecastLayer's own separate risk-adjusted overlay (a
    # pre-existing, differently-scoped computation for the Scenario Analysis tab) never double-counts
    # against it; see docs comment on Finance::Receivables::ExpectedCollectionsProvider.
    def initialize(user:, days: 30, income_adjustment: 0, expense_adjustment: 0, engine: nil, fx_snapshot: nil, excluded_income_ids: [],
      fold_expected_collections: false, receivables_analysis: nil)
      @user = user
      @receivables_analysis = receivables_analysis
      @fx_assumption = fx_snapshot
      @excluded_income_ids = excluded_income_ids
      @fold_expected_collections = fold_expected_collections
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

    # The forecast every read-only surface quotes (Ask Billie, BillieCommand, Next Step): exactly the
    # Forecast page's primary view at its default engine — same engine choice, recurring overlay, loan
    # exclusion, expected collections and learned correction — so a number quoted in a conversation is
    # the number the page shows. Scenario adjustments stay page-only.
    def self.canonical(user:, days: 30)
      new(user: user, days: days, fold_expected_collections: true)
    end

    def self.linear_points(today, days, opening, daily_net)
      (0..days).map { |day| {date: today + day, balance: (opening + daily_net * day).round(2)} }
    end

    # Accounts in more than one currency (or FX pockets): the forecast then values everything in the
    # reporting currency through Fx::Portfolio instead of reading one ledger's balance.
    # `accounts` (optional): all of the user's bank accounts, already loaded (saves a query; same test
    # as the SQL `currency <> profile_currency`, which never matches an account without a currency).
    def self.multiple_units?(user, profile_currency, accounts: nil)
      other = accounts ? accounts.any? { |account| !account.currency.nil? && account.currency != profile_currency } : user.finance_bank_accounts.where.not(currency: profile_currency).exists?
      other ||
        Fx::Portfolio::Pocket.where(bank_account: user.finance_bank_accounts).exists?
    end

    # This forecast as movements from a zero baseline, for summary surfaces that add the balance they
    # already show (Finance::OverviewData#forecast). Without a scope it is exactly #to_h's projection —
    # same engine, recurring overlay, expected collections and learned correction — so a whole-ledger
    # summary can never disagree with the Forecast page. With a scope (one account, or one currency of a
    # multi-currency ledger) it applies the same baseline exclusions and recurring overlay to that slice
    # only, with the linear engine: Prophet/Chronos fits, the learned correction and expected collections
    # are calibrated on the whole ledger in its reporting currency and do not transfer to a slice.
    def movements(scope: nil, currency: nil, account_ids: nil)
      @relative = true
      @slice = scope ? {scope: scope, currency: currency, account_ids: account_ids} : nil
      to_h(sync_balance: false)[:points].map { |point| {date: point[:date], balance: point[:balance]} }
    ensure
      @relative = false
      @slice = nil
    end

    def to_h(sync_balance: true)
      @recurring_occurrences = @owned_accounts = @user_accounts = nil # per run: see user_accounts / occurrence_dates
      today = @user.finance_today
      profile = Profile.find_by(user_id: @user.id)
      currency = @slice ? @slice[:currency] : Fx::Preferences.new(@user).read[:base_currency]
      # An account without its own currency is denominated in the ledger's (as Finance::OverviewData reads it).
      @profile_currency = profile&.currency || currency
      sheet = @fx_assumption || Fx::Store.new.latest(on: today)
      @fx_values = Fx::LedgerValues.new(currency: currency, assumption_on: today, snapshot: sheet)
      if @relative
        # Movements only: the caller supplies its own balance, so none is read or synchronized here.
        balance_summary = {complete: true}
        balance = BigDecimal(0)
        multiple_units = false
      else
        balance_summary = sync_balance ? BalanceSync.call(user: @user, profile: profile, accounts: user_accounts) : BalanceSync.summary(user: @user, currency: profile&.currency, accounts: user_accounts)
        balance = sync_balance ? (profile.current_balance if profile&.balance_available?) : profile&.displayed_balance(balance_summary)
        multiple_units = self.class.multiple_units?(@user, @profile_currency, accounts: user_accounts)
        if multiple_units
          funds = Fx::Portfolio.new(user: @user, on: today).value(to: currency, snapshot: sheet)
          balance = funds[:available_funds]&.to_d
          balance_summary = balance_summary.merge(complete: !balance.nil? && funds[:liquid_balances_missing].to_i.zero?)
        elsif balance && profile && profile.currency != currency
          balance = Fx::Valuation.new(snapshot: sheet, on: today).convert(amount: balance, from: profile.currency, to: currency)[:converted_amount]&.to_d
        end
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
      # Receivable income is counted once (PWA-047). When open invoices are folded in as expected collections,
      # the ledger income of invoice payments already received leaves the statistical baseline, as the
      # Scenario Analysis baseline and the receivables layer already do (ReceivablePayment.forecast_exclusions).
      # Otherwise the same stream entered twice: smoothed through the average and again invoice by invoice.
      expected_collections = fold_expected_collections(today: today, currency: currency, sheet: sheet, horizon_end: today + @days)
      @income_exclusions = expected_collections[:included_count].positive? ? (@excluded_income_ids | receivable_income_ids(today)) : @excluded_income_ids
      transactions = baseline(ledger.included.where(booked_on: (today - 89)..today, recurring_rule_id: nil))
      # Historical average: normally the last 90 days up to today. If the data is stale (nothing in
      # those 90 days), use the 90 days ending at the latest transaction instead, so a gap with no
      # uploaded statements is never counted as zero income and spending.
      known = baseline(ledger.included.where(booked_on: ..today, recurring_rule_id: nil))
      # Whether there is any ledger history at all (for has_history/no_transactions/stale-history
      # messaging) still looks at every transaction, recurring-posted ones included: those rows are
      # real history, only excluded above from the statistical average itself.
      first_date, last_known, last_known_overall, first_date_overall = history_dates(today)
      window_end = (last_known && last_known >= today - 89) ? today : last_known
      avg_scope = window_end ? known.where(booked_on: (window_end - 89)..window_end) : known.none
      # With current data the averaging window is exactly `transactions`, whose first date is known.
      avg_first = (window_end == today) ? first_date : avg_scope.minimum(:booked_on)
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

      if !@slice && @engine == "prophet" && (projection = prophet_projection(today))
        method = :prophet
        first_date = projection[:first_date]
        history_days = (today - first_date).to_i + 1
        days = projection[:rows].first(@days)
        daily_income = days.sum { |day| BigDecimal(day.income.to_s) } / @days * income_factor
        daily_expenses = days.sum { |day| BigDecimal(day.expenses.to_s) } / @days * expense_factor
        points = balance_available ? prophet_points(days, current_balance, today, income_factor, expense_factor) : []
      elsif !@slice && @engine == "chronos" && (projection = chronos_projection(transactions, first_date, today, current_balance, balance_available, currency))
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

      points = apply_recurring_projection(points, expected_collections[:deltas]) if points.any? && expected_collections[:deltas].any?

      # Data Loop D (docs/architecture/cash-flow-forecast-2.md): a daily balance correction, learned
      # from this person's own verified Finance::ForecastOutcome history by Finance::ForecastPatterns
      # (reusing Finance::Knowledge — no second learning engine), only ever applied once it has reached
      # "active" with real, current evidence (never a single lucky outcome, never fabricated).
      learned_daily_bias = (points.any? && !@slice) ? ForecastPatterns.daily_bias(@user) : nil
      points = apply_daily_bias(points, learned_daily_bias) if learned_daily_bias && !learned_daily_bias.zero?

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
      assumptions << I18n.t("billie.backend.forecast_expected_collections_included", count: expected_collections[:included_count]) if expected_collections[:included_count].positive?
      assumptions << I18n.t("billie.backend.forecast_learned_adjustment", amount: learned_daily_bias.to_s("F")) if learned_daily_bias && !learned_daily_bias.zero?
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
        assumptions: assumptions,
        recurring_occurrences: recurring[:occurrences],
        expected_collections: expected_collections[:entries],
        # Income rows left out of the statistical baseline (the caller's and, when collections are folded,
        # the receivable payments). Finance::ForecastSnapshotter stores them so that
        # Finance::ForecastReconciliation compares the baseline with actual income on the same terms.
        excluded_income_ids: @income_exclusions,
        learned_daily_bias: learned_daily_bias
      }
    end

    private

    # Every transaction the forecast may read: the whole ledger, or the slice #movements was given.
    def ledger
      @slice ? @slice[:scope] : Transaction.where(user_id: @user.id)
    end

    # [first_date, last_known, last_known_overall, first_date_overall] from one query: the MIN/MAX
    # booked_on of `transactions` and `known` (the baseline: no recurring-posted rows, no projected loan
    # repayment entries) and of every included row up to today, overall and in the last 90 days. Same
    # values as the four separate MIN/MAX queries it replaces (each ~one Neon round trip).
    def history_dates(today)
      column = "#{Transaction.quoted_table_name}.booked_on"
      ids = @loan_payment_ids || []
      counted = "#{Transaction.quoted_table_name}.recurring_rule_id IS NULL"
      counted += " AND #{Transaction.quoted_table_name}.id NOT IN (#{ids.map { |id| Transaction.connection.quote(id) }.join(", ")})" if ids.any?
      recent = Transaction.sanitize_sql_array(["#{column} >= ?", today - 89])
      row = ledger.included.where(booked_on: ..today).pick(
        Arel.sql("MIN(#{column}) FILTER (WHERE #{counted} AND #{recent})"),
        Arel.sql("MAX(#{column}) FILTER (WHERE #{counted})"),
        Arel.sql("MAX(#{column})"),
        Arel.sql("MIN(#{column}) FILTER (WHERE #{recent})")
      )
      row || [nil, nil, nil, nil]
    end

    # The statistical baseline without the entries of loan repayments the recurring projection already counts.
    def baseline(scope)
      ids = @loan_payment_ids || []
      ids.empty? ? scope : scope.where.not(id: ids)
    end

    # Opening balances use the original ledger. Only the forecast income inputs are filtered.
    def forecast_income(scope)
      scope.income_kind.where.not(id: @income_exclusions || @excluded_income_ids)
    end

    # Ledger income rows that are payments of the person's own invoices. A failure never breaks the forecast.
    def receivable_income_ids(today)
      ReceivablePayment.forecast_exclusions(@user, as_of: today)
    rescue => error
      Rails.logger.error("Receivable income exclusions failed (#{error.class}).")
      []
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
      occurrences = []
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
        account = owned_account(template["account_id"])
        next unless account
        next if @slice && !@slice[:account_ids].include?(account.id)
        account_currency = account.currency.presence || @profile_currency
        converted = (account_currency == currency) ? amount : Fx::Valuation.new(snapshot: sheet, on: today).convert(amount: amount, from: account_currency, to: currency)[:converted_amount]&.to_d
        unless converted
          unvalued += 1
          next
        end
        signed = if repayment then -converted
        elsif kind == "income" then converted * income_factor
        else -converted * expense_factor
        end
        included += 1
        dates.each do |date|
          applied_on = [date, today].max
          deltas[applied_on] += signed
          # Data Loop B evidence (Finance::ForecastAssumptionBuilder): only genuinely future, not
          # yet posted, occurrences are worth a person's confirmation — one already folded into
          # today's bucket because it was overdue has no meaningful "will this happen" question left.
          occurrences << {rule_id: rule.id, date: applied_on, amount: signed, currency: currency, amount_kind: rule.amount_kind} if date > today
        end
      end
      {deltas: deltas, occurrences: occurrences, included_count: included, unknown_count: unknown, unvalued_count: unvalued}
    end

    # Data Loop B seam (docs/architecture/cash-flow-forecast-2.md): probability-weighted expected
    # receivable collections from Finance::Receivables::ExpectedCollectionsProvider, the agreed
    # read-only contract with Receivables Intelligence 2.0 (DEMO_MASTER.md). Entries already matched
    # to a customer's own RecurringRule are excluded here (already_counted_as_recurring_income) so
    # the same money is never added twice — once as "recurring income" and again as "expected
    # collection". Disabled by default (see #initialize); never raises into the forecast page.
    def fold_expected_collections(today:, currency:, sheet:, horizon_end:)
      empty = {deltas: Hash.new(BigDecimal(0)), entries: [], included_count: 0}
      return empty unless @fold_expected_collections && !@slice && defined?(Finance::Receivables) && Finance::Receivables.enabled?
      raw = Finance::Receivables::ExpectedCollectionsProvider.call(user: @user, as_of: today, horizon_days: @days, analysis: @receivables_analysis)
      deltas = Hash.new(BigDecimal(0))
      entries = []
      raw.each do |entry|
        next if entry[:already_counted_as_recurring_income]
        next if entry[:expected_on] > horizon_end
        amount = if entry[:currency] == currency
          entry[:expected_amount]
        else
          Fx::Valuation.new(snapshot: sheet, on: today).convert(amount: entry[:expected_amount], from: entry[:currency], to: currency)[:converted_amount]&.to_d
        end
        next unless amount
        applied_on = [entry[:expected_on], today].max
        deltas[applied_on] += amount
        entries << entry
      end
      {deltas: deltas, entries: entries, included_count: entries.size}
    rescue => error
      Rails.logger.error("Expected-collections fold failed (#{error.class}).")
      empty
    end

    def liquid_to_loan?(rule)
      template = rule.template.is_a?(Hash) ? rule.template : {}
      from = owned_account(template["account_id"])
      to = owned_account(template["to_account_id"])
      !!(from && to && LIQUID_TYPES.include?(from.account_type) && to.account_type == "loan")
    end

    # The occurrences of a rule the forecast still expects inside the window: unhandled future ones, and
    # the due ones whose money can still be outside the balance. Which those are (and why a past date of a
    # rule that is never posted is not counted once per elapsed period, PWA-046) is decided in one place:
    # Finance::RecurringForecastOccurrences.
    def occurrence_dates(rule, today)
      @recurring_occurrences ||= RecurringForecastOccurrences.new(@user, today: today)
      @recurring_occurrences.dates(rule, through: today + @days)
    end

    # Every bank account of this user, read once per run (balance summary, currency check, recurring overlay);
    # the user's association when the request already loaded it, as the recurring overlay always read it.
    def user_accounts = @user_accounts ||= @user.finance_bank_accounts.to_a

    # The person's own account by template id (was a find_by per rule); ids cast the way find_by casts them.
    def owned_account(id)
      @owned_accounts ||= user_accounts.index_by(&:id)
      key = ActiveModel::Type::Integer.new.cast(id)
      key && @owned_accounts[key]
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

    # Data Loop D consumption: a flat per-day correction, scaled by how many days out each point is
    # from today (day 0 is never adjusted — it is the known starting balance, not a projection).
    def apply_daily_bias(points, daily_bias)
      today = points.first[:date]
      points.map do |point|
        offset = (point[:date] - today).to_i
        next point if offset.zero?
        delta = (daily_bias * offset).round(2)
        adjusted = point.merge(balance: point[:balance] + delta)
        adjusted[:lower] = point[:lower] + delta if point.key?(:lower)
        adjusted[:upper] = point[:upper] + delta if point.key?(:upper)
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
      scope = baseline(ledger.included.where(booked_on: ..today, recurring_rule_id: nil))
      daily_income = @fx_values.grouped(forecast_income(scope), :booked_on)
      daily_expenses = @fx_values.grouped(scope.expense_kind, :booked_on).transform_values(&:-@)
      unless ProphetProjector.eligible?(daily_income, daily_expenses, today: today)
        @model_notice = I18n.t("billie.backend.prophet_short_history", history_days: ProphetProjector::MIN_HISTORY_DAYS, active_days: ProphetProjector::MIN_ACTIVE_DAYS)
        return
      end

      cache_key = [PROPHET_CACHE_NAMESPACE, @user.id]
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
