require "bigdecimal"

module Finance
  # Data Loop C (docs/architecture/cash-flow-forecast-2.md): compares an immutable
  # Finance::ForecastSnapshot against what the ledger actually shows once some or all of its horizon
  # has elapsed, and attributes the gap to a cause where the evidence actually supports one.
  #
  # Aggregate causes (missing_account_data, unexpected_income, unexpected_expense,
  # model_estimation_error, unknown_cause) come from actual-vs-predicted inflow/outflow totals alone,
  # as in P0. Event-level causes (payment_delay, incorrect_recurring_pattern,
  # payment_amount_difference) now come from Data Loop B: #match_assumptions! matches each
  # Finance::ForecastAssumption behind the snapshot (a recurring occurrence, or an expected receivable
  # collection) against an actual transaction/payment once it matures, and only the ones with real
  # matched evidence (or, for incorrect_recurring_pattern, a person's own dispute plus a confirmed
  # non-occurrence) get attributed. one_time_transaction_distortion, seasonal_variation and
  # currency_movement stay unattributed: they would need a cross-period seasonal baseline or an
  # FX-rate-delta-specific evidence pipeline that per-event confirmation data does not carry, and
  # guessing at them from the aggregate numbers alone would be exactly the kind of fabricated
  # attribution the owner's spec prohibits.
  module ForecastReconciliation
    BATCH_LIMIT = 500
    # Minimum size of a predicted/actual gap worth attributing to anything at all: whichever is
    # larger of a flat amount or a share of the covered window's predicted cash movement, so a
    # forecast with very little activity isn't flagged over noise-level differences.
    TOLERANCE_ABSOLUTE = BigDecimal(25)
    TOLERANCE_RATIO = BigDecimal("0.1")
    # Data Loop B event-level attribution (see Finance::ForecastAssumption): how late a matched
    # occurrence can post before it counts as a real delay, and how far its amount can differ before
    # it counts as a real amount difference, rather than ordinary posting-date/rounding noise.
    DELAY_TOLERANCE_DAYS = 3
    AMOUNT_DIFFERENCE_RATIO = BigDecimal("0.1")
    AMOUNT_DIFFERENCE_ABSOLUTE = BigDecimal(5)

    module_function

    def run(limit: BATCH_LIMIT)
      touched_users = {}
      reconciled = ForecastSnapshot.includes(:user, :outcome).needing_reconciliation.order(:generated_on).limit(limit).count do |snapshot|
        outcome = reconcile!(snapshot)
        touched_users[snapshot.user_id] = snapshot.user if outcome.terminal?
        true
      rescue => error
        Rails.logger.error("Forecast reconciliation failed for snapshot #{snapshot.id} (#{error.class}).")
        false
      end
      # Data Loop D/E: re-evaluate learned forecast patterns once per user actually touched this
      # sweep, not per snapshot — promotion itself is idempotent either way (see
      # Finance::ForecastPatterns.promote!) but there is no reason to repeat the query N times.
      touched_users.each_value do |user|
        ForecastPatterns.promote!(user)
      rescue => error
        Rails.logger.error("Forecast pattern promotion failed for user #{user.id} (#{error.class}).")
      end
      reconciled
    end

    def reconcile!(snapshot)
      user = snapshot.user
      today = user.finance_today
      window_start = snapshot.generated_on
      ending_on = snapshot.ending_on
      last_booked = Transaction.where(user_id: user.id).included.where(booked_on: ..today).maximum(:booked_on)
      # last_booked is nil when the person has no transaction history at all; that must stay "no
      # coverage", never be compacted away into a false reading of coverage through ending_on.
      coverage_through = last_booked && [last_booked, ending_on].min
      coverage_through = nil if coverage_through && coverage_through <= window_start

      outcome = ForecastOutcome.find_or_initialize_by(forecast_snapshot_id: snapshot.id, user_id: user.id)
      outcome.horizon_days = snapshot.days
      outcome.currency = snapshot.currency
      outcome.evaluated_at = Time.current
      outcome.coverage_through = coverage_through

      # Generated today: not even one full day has elapsed, so there is nothing to compare yet —
      # genuinely too early, not evidence of missing data (see ForecastOutcome::STATES).
      if today <= window_start
        outcome.state = "pending"
        outcome.error_causes = []
        outcome.evidence = {"reason" => "horizon_not_started"}
        return outcome.tap(&:save!)
      end

      if coverage_through.nil?
        outcome.state = "insufficient_data"
        outcome.error_causes = []
        outcome.evidence = {"reason" => "no_transaction_coverage_since_snapshot"}
        return outcome.tap(&:save!)
      end

      covered_days = (coverage_through - window_start).to_i
      actuals = actual_flows(user: user, snapshot: snapshot, from: window_start, through: coverage_through)
      predicted_inflows = (snapshot.daily_income * covered_days).round(2)
      predicted_outflows = (snapshot.daily_expenses * covered_days).round(2)
      predicted_net = predicted_inflows - predicted_outflows

      outcome.predicted_inflows = predicted_inflows
      outcome.predicted_outflows = predicted_outflows
      outcome.predicted_net_cash_flow = predicted_net
      outcome.actual_inflows = actuals[:inflows]
      outcome.actual_outflows = actuals[:outflows]
      outcome.actual_net_cash_flow = actuals[:inflows] - actuals[:outflows]

      if snapshot.balance_available
        outcome.predicted_ending_balance = snapshot.starting_balance + predicted_net
        outcome.actual_ending_balance = snapshot.starting_balance + outcome.actual_net_cash_flow
        outcome.balance_error = outcome.actual_ending_balance - outcome.predicted_ending_balance
      else
        outcome.predicted_ending_balance = nil
        outcome.actual_ending_balance = nil
        outcome.balance_error = nil
      end

      outcome.state = (coverage_through >= ending_on) ? "verified" : "partially_observed"
      match_assumptions!(snapshot, through: coverage_through)
      aggregate_causes = attribute_causes(snapshot: snapshot, outcome: outcome, predicted_inflows: predicted_inflows, predicted_outflows: predicted_outflows)
      outcome.error_causes = (aggregate_causes + assumption_causes(snapshot, through: coverage_through)).uniq
      outcome.evidence = {
        "covered_days" => covered_days, "requested_days" => snapshot.days,
        "income_error" => (outcome.actual_inflows - predicted_inflows).to_s("F"),
        "expense_error" => (outcome.actual_outflows - predicted_outflows).to_s("F")
      }
      outcome.tap(&:save!)
    end

    def actual_flows(user:, snapshot:, from:, through:)
      scope = Transaction.where(user_id: user.id).included.where(booked_on: (from + 1)..through)
      sheet = Fx::Store.new.latest(on: user.finance_today)
      values = Fx::LedgerValues.new(currency: snapshot.currency, assumption_on: user.finance_today, snapshot: sheet)
      inflows = values.sum(scope.income_kind.where.not(id: snapshot.excluded_income_ids))
      outflows = -values.sum(scope.expense_kind)
      {inflows: inflows.round(2), outflows: outflows.round(2)}
    end

    def attribute_causes(snapshot:, outcome:, predicted_inflows:, predicted_outflows:)
      causes = []
      causes << "missing_account_data" if !snapshot.balance_available || !snapshot.balance_complete
      turnover = predicted_inflows.abs + predicted_outflows.abs
      threshold = [turnover * TOLERANCE_RATIO, TOLERANCE_ABSOLUTE].max
      income_error = outcome.actual_inflows - predicted_inflows
      expense_error = outcome.actual_outflows - predicted_outflows
      if income_error.abs > threshold
        causes << (income_error.positive? ? "unexpected_income" : "unknown_cause")
      end
      if expense_error.abs > threshold
        causes << (expense_error.positive? ? "unexpected_expense" : "unknown_cause")
      end
      if causes.empty? && outcome.balance_error && outcome.balance_error.abs > threshold
        causes << "model_estimation_error"
      end
      causes.uniq
    end

    # Data Loop B: resolves every mature, not-yet-matched assumption behind this snapshot against an
    # actual transaction (a recurring occurrence) or receivable payment (an expected collection).
    # Idempotent: an already-matched assumption is never re-queried.
    def match_assumptions!(snapshot, through:)
      return unless through
      snapshot.forecast_assumptions.where(status: %w[unconfirmed confirmed disputed]).where(expected_on: ..through).find_each do |assumption|
        transaction = matching_transaction(user: snapshot.user, assumption: assumption)
        assumption.match!(transaction) if transaction
      end
    end

    def matching_transaction(user:, assumption:)
      case assumption.kind
      when "recurring_occurrence"
        Transaction.where(user_id: user.id, recurring_rule_id: assumption.source_id, recurring_on: assumption.expected_on).first
      when "expected_collection"
        ReceivablePayment.where(user_id: user.id, invoice_id: assumption.source_id).order(received_on: :desc).first&.ledger_transaction
      end
    end

    # Event-level causes, built only from assumptions this snapshot actually carries and their real
    # resolution (a matched transaction, or a dispute that the horizon's end confirmed was correct).
    def assumption_causes(snapshot, through:)
      return [] unless through
      assumptions = snapshot.forecast_assumptions.where(expected_on: ..through).to_a
      causes = []
      if assumptions.any? { |assumption| assumption.kind == "recurring_occurrence" && assumption.status == "disputed" }
        causes << "incorrect_recurring_pattern"
      end
      assumptions.select { |assumption| assumption.status == "matched" }.each do |assumption|
        transaction = assumption.matched_transaction
        next unless transaction
        causes << "payment_delay" if (transaction.booked_on - assumption.expected_on).to_i.abs > DELAY_TOLERANCE_DAYS
        amount_threshold = [assumption.expected_amount.abs * AMOUNT_DIFFERENCE_RATIO, AMOUNT_DIFFERENCE_ABSOLUTE].max
        causes << "payment_amount_difference" if (transaction.amount.abs - assumption.expected_amount.abs).abs > amount_threshold
      end
      causes.uniq
    end
  end
end
