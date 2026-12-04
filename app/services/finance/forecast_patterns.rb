module Finance
  # Data Loop D (docs/architecture/cash-flow-forecast-2.md; see 3a421bc2's message for why P0
  # deferred it): promotes a *pattern* noticed across many of this person's own verified
  # Finance::ForecastOutcome rows — "forecasts for this person consistently come in higher/lower than
  # predicted" — into an active, auditable, reversible learned correction, reusing
  # Finance::Knowledge/Finance::KnowledgeRevision/Finance::LearningScope exactly the way InsightPatterns
  # does for monthly spending observations. Not a second learning engine: every state transition goes
  # through Finance::Knowledge.record_pattern, and the one magnitude this module ever reports is
  # recomputed from the live Finance::ForecastOutcome rows an active row's evidence still points at —
  # never cached or fabricated, so deleted/edited evidence can never leave a stale number behind.
  #
  # Two independent scopes, same mechanism:
  # - baseline (KEYS / #daily_bias): this person's plain forecasts (no scenario adjustment). Consumed
  #   automatically by Finance::CashFlowForecast — a *subsequent forecast actually changes* once this
  #   reaches "active".
  # - scenario (SCENARIO_KEYS / #scenario_daily_bias): forecasts where the person applied a non-zero
  #   income/expense adjustment ("Data Loop E", scenario-outcome learning). This is *informational
  #   only* (Finance::ForecastScenariosController shows it as a note) — a scenario is the person's own
  #   deliberate hypothetical, so Loop E never silently overrides what they asked to see.
  module ForecastPatterns
    UNDERESTIMATE = "pattern/net_cash_flow_underestimate"
    OVERESTIMATE = "pattern/net_cash_flow_overestimate"
    SCENARIO_UNDERESTIMATE = "pattern/scenario_net_underestimate"
    SCENARIO_OVERESTIMATE = "pattern/scenario_net_overestimate"
    KEYS = [UNDERESTIMATE, OVERESTIMATE].freeze
    SCENARIO_KEYS = [SCENARIO_UNDERESTIMATE, SCENARIO_OVERESTIMATE].freeze
    ALL_KEYS = (KEYS + SCENARIO_KEYS).freeze
    # Same "three independent pieces of evidence" convention Finance::Knowledge uses for merchant
    # categorization (KnowledgeRevision#evidence is capped at 3 anyway) — never promote off one or two
    # verified outcomes, however large the gap looked.
    EVIDENCE_SIZE = 3

    module_function

    def label(key)
      I18n.t(
        {
          UNDERESTIMATE => "billie.knowledge.forecast_net_cash_flow_underestimate",
          OVERESTIMATE => "billie.knowledge.forecast_net_cash_flow_overestimate",
          SCENARIO_UNDERESTIMATE => "billie.knowledge.forecast_scenario_net_underestimate",
          SCENARIO_OVERESTIMATE => "billie.knowledge.forecast_scenario_net_overestimate"
        }.fetch(key)
      )
    end

    # The active, currently-evidenced daily balance correction for this person's baseline forecasts,
    # or nil when there isn't one yet — "unknown must stay unknown", never zero-filled.
    def daily_bias(user) = bias_for(user, UNDERESTIMATE, OVERESTIMATE)

    # Same computation, scenario scope (Data Loop E) — informational only, see module doc.
    def scenario_daily_bias(user) = bias_for(user, SCENARIO_UNDERESTIMATE, SCENARIO_OVERESTIMATE)

    # {key => {state:, evidence_count:, daily_bias: BigDecimal|nil}} for the Forecast Performance tab.
    def summary(user)
      ALL_KEYS.index_with do |key|
        row = Knowledge.head(user, key)
        next {state: "none", evidence_count: 0, daily_bias: nil} unless row
        outcomes = current_outcomes(user, row)
        {state: row.state, evidence_count: outcomes.size, daily_bias: (average_daily_error(outcomes) if row.state == "active" && outcomes.size == EVIDENCE_SIZE)}
      end
    end

    # Re-evaluates both scopes from this person's current verified outcomes. Idempotent and safe to
    # call repeatedly (from Finance::ForecastReconciliation.run's sweep, or directly in a test) —
    # re-promoting identical evidence is a no-op, and a contradicted active row is revoked.
    def promote!(user)
      promote_pair!(user, UNDERESTIMATE, OVERESTIMATE, scenario: false)
      promote_pair!(user, SCENARIO_UNDERESTIMATE, SCENARIO_OVERESTIMATE, scenario: true)
    end

    # A person's own rejection of a learned correction ("Forecast Performance" tab, feedback
    # withdrawal for Data Loop D/E) — immediately revokes it, same semantics as
    # Finance::Knowledge.reject_candidate. A later #promote! can re-promote it only from fresh evidence
    # (the revoked evidence is never reused: #promote_pair! always recomputes from current outcomes).
    def reject!(user, scenario: false)
      (scenario ? SCENARIO_KEYS : KEYS).each do |key|
        row = Knowledge.head(user, key)
        next unless row && %w[candidate shadow active].include?(row.state)
        Knowledge.record_pattern(user, key, "revoked", "user_review", row.evidence)
      end
    end

    # Whether an active row rolled back to (Finance::Knowledge#restore_through!) still holds: its
    # evidence outcomes still exist and still point the same direction. Mirrors
    # Finance::InsightPatterns.restorable?'s contract for the other registry of pattern keys.
    def restorable?(user, row)
      return false unless ALL_KEYS.include?(row.match_key) && row.evidence.size == EVIDENCE_SIZE && row.expires_at.future?
      outcomes = current_outcomes(user, row)
      return false unless outcomes.size == EVIDENCE_SIZE
      scenario = SCENARIO_KEYS.include?(row.match_key)
      under, over = scenario ? [SCENARIO_UNDERESTIMATE, SCENARIO_OVERESTIMATE] : [UNDERESTIMATE, OVERESTIMATE]
      consistent_direction(outcomes) == (row.match_key == under ? :underestimate : :overestimate)
    end

    def bias_for(user, under_key, over_key)
      [under_key, over_key].each do |key|
        row = Knowledge.head(user, key)
        next unless row&.state == "active"
        outcomes = current_outcomes(user, row)
        next unless outcomes.size == EVIDENCE_SIZE
        return average_daily_error(outcomes)
      end
      nil
    end
    private_class_method :bias_for

    def current_outcomes(user, row)
      ForecastOutcome.where(user_id: user.id, id: row.evidence).to_a
    end
    private_class_method :current_outcomes

    def average_daily_error(outcomes)
      per_outcome = outcomes.map { |outcome| outcome.balance_error / outcome.horizon_days }
      (per_outcome.sum / per_outcome.size).round(2)
    end
    private_class_method :average_daily_error

    def tolerance_exceeded?(outcome)
      return false unless outcome.balance_error
      turnover = outcome.predicted_inflows.to_d.abs + outcome.predicted_outflows.to_d.abs
      threshold = [turnover * ForecastReconciliation::TOLERANCE_RATIO, ForecastReconciliation::TOLERANCE_ABSOLUTE].max
      outcome.balance_error.abs > threshold
    end
    private_class_method :tolerance_exceeded?

    def direction(outcome) = outcome.balance_error.positive? ? :underestimate : :overestimate
    private_class_method :direction

    def consistent_direction(outcomes)
      directions = outcomes.map { |outcome| direction(outcome) }
      (directions.uniq.size == 1) ? directions.first : nil
    end
    private_class_method :consistent_direction

    def qualifying_scope(user, scenario:)
      scope = ForecastOutcome.for_user(user).verified.joins(:forecast_snapshot).where.not(balance_error: nil)
      if scenario
        scope.where("finance_forecast_snapshots.income_adjustment <> 0 OR finance_forecast_snapshots.expense_adjustment <> 0")
      else
        scope.where(finance_forecast_snapshots: {income_adjustment: 0, expense_adjustment: 0})
      end
    end
    private_class_method :qualifying_scope

    # Looks at this scope's most recent EVIDENCE_SIZE qualifying outcomes as one window, regardless of
    # which of the two keys each one points to — so a recent run of contradicting evidence naturally
    # displaces (revokes) a stale conclusion instead of being invisible to it just because the older
    # key's own evidence happens not to have changed.
    def promote_pair!(user, under_key, over_key, scenario:)
      qualifying = qualifying_scope(user, scenario: scenario).order(:evaluated_at).to_a.select { |outcome| tolerance_exceeded?(outcome) }
      recent = qualifying.last(EVIDENCE_SIZE)
      agreed_direction = (recent.size == EVIDENCE_SIZE) ? consistent_direction(recent) : nil
      active_key = agreed_direction && ((agreed_direction == :underestimate) ? under_key : over_key)
      [under_key, over_key].each do |key|
        head = Knowledge.head(user, key)
        if key == active_key
          evidence = recent.map(&:id)
          next if head&.state == "active" && head.evidence.sort == evidence.sort
          next if previously_rejected?(user, key, evidence)
          Knowledge.record_pattern(user, key, "candidate", "evaluation", evidence.first(1))
          Knowledge.record_pattern(user, key, "shadow", "evaluation", evidence.first(2))
          Knowledge.record_pattern(user, key, "active", "evaluation", evidence)
        elsif head && %w[candidate shadow active].include?(head.state)
          Knowledge.record_pattern(user, key, "revoked", "evaluation", head.evidence)
        end
      end
    end
    private_class_method :promote_pair!

    # A person's explicit rejection (#reject!) must stick until genuinely fresh evidence arrives —
    # never silently re-promoted from the exact same evidence set it was rejected from.
    def previously_rejected?(user, key, evidence)
      Knowledge.history(user).where(match_key: key, state: "revoked").any? { |row| row.evidence.sort == evidence.sort }
    end
    private_class_method :previously_rejected?
  end
end
