module Finance
  # When a finished budget period closes, and what a later difference does to it (NIGHTLY_REVIEW F4, owner
  # decision O4; docs/architecture/budget-engine.md §10). Ruby twin of closePolicy/closable/inGrace in
  # packages/finance-core/src/budget/restatement.ts (shared fixture budget-restatements.json).
  #
  #   restatement            closes the day after the period ends, as the engine always did. A later difference
  #                          becomes an applied, versioned restatement; the original closed row is untouched.
  #   grace_period           closes `grace_days` after the period ends (30 by default), then stays frozen: a
  #                          later difference is recorded with applied = false and changes no figure.
  #
  # Set with BILLIE_BUDGET_CLOSED_PERIOD_POLICY and BILLIE_BUDGET_CLOSE_GRACE_DAYS. Which of the two is the
  # product's policy is owner decision O4, not yet taken. Until it is, nothing configured (or an unknown value)
  # means the engine's behaviour before this change, plus an audit trail: `grace_period` with 0 days, i.e. a
  # period closes the day after it ends, its figures never change afterwards, and a later difference is only
  # recorded (applied = false). The default therefore never changes a figure anyone has already seen. Neither
  # policy edits a closed row, and neither closes a period earlier than before.
  module BudgetClosePolicy
    MODES = %w[restatement grace_period].freeze
    # O4 undecided: frozen history (see above). Changing this is the owner's decision, not an engineering one.
    DEFAULT_MODE = "grace_period"
    DEFAULT_GRACE_DAYS = 30
    MAX_GRACE_DAYS = 120
    MODE_ENV = "BILLIE_BUDGET_CLOSED_PERIOD_POLICY"
    GRACE_ENV = "BILLIE_BUDGET_CLOSE_GRACE_DAYS"

    module_function

    def current = build(ENV[MODE_ENV], ENV[GRACE_ENV])

    def build(mode = nil, grace_days = nil)
      configured = MODES.include?(mode.to_s)
      mode = configured ? mode.to_s : DEFAULT_MODE
      # A chosen grace period waits 30 days unless told otherwise; the unconfigured default closes as before.
      fallback = (configured && mode == "grace_period") ? DEFAULT_GRACE_DAYS : 0
      days = Integer(grace_days.to_s, 10, exception: false)
      days = fallback if days.nil? || days.negative?
      {mode: mode, grace_days: [days, MAX_GRACE_DAYS].min}
    end

    def applies_restatements?(policy) = policy[:mode] == "restatement"

    # Whether a window ending on `to` may be closed on `today` (the person's own calendar day).
    def closable?(to, today, policy) = !to.nil? && to + policy[:grace_days] < today

    # Whether a finished window is being held open by the grace period on `today`.
    def in_grace?(to, today, policy) = !to.nil? && to < today && !closable?(to, today, policy)
  end
end
