module Finance
  # Budget lifecycle (Budget spec §12): the guarded state machine shared with
  # packages/finance-core/src/budget/lifecycle.ts (same transition table from the shared schema, same guards,
  # same error codes). Pure checks (.check, .due) plus #apply_due, which runs the deterministic automatic
  # transitions (scheduled start reached, end passed, goal reached) for one user through Finance::BudgetActions
  # so each one is locked, audited and recorded as a revision with reason "automation:<rule>".
  #
  # Paused budgets keep matching transactions (actuals and history stay current) but leave active totals,
  # alerts and automation. Archived budgets are kept for reference and never deleted by the lifecycle.
  class BudgetLifecycle
    TRANSITIONS = Domain::BUDGET_TRANSITIONS
    STATUSES = Domain::BUDGET_STATUSES
    AUTOMATION_PREFIX = "automation:"

    # Error code (String) or nil when `from` → `to` is allowed on `today`.
    # period: a BudgetPeriods config (starts_on/ends_on/kind); goal_reached: until_goal_reached budgets.
    def self.check(from:, to:, period:, today:, goal_reached: false)
      return "status_invalid" unless STATUSES.include?(from.to_s) && STATUSES.include?(to.to_s)
      return "transition_not_allowed" unless TRANSITIONS.fetch(from.to_s).include?(to.to_s)
      config = BudgetPeriods.config(period)
      starts_on, ends_on = config[:starts_on], config[:ends_on]
      case to.to_s
      when "scheduled"
        return "start_date_required" unless starts_on.is_a?(Date)
        return "start_not_in_future" if starts_on <= today
      when "active"
        return "start_in_future" if starts_on.is_a?(Date) && starts_on > today
        return "period_ended" if ends_on.is_a?(Date) && ends_on < today
      when "completed"
        if from.to_s == "archived"
          running = !ends_on.is_a?(Date) || ends_on >= today
          return "unarchive_requires_ended" if running && !goal_reached
        end
      end
      nil
    end

    # "active" now, or "scheduled" for a future start.
    def self.activation_status(period, today)
      starts_on = BudgetPeriods.config(period)[:starts_on]
      (starts_on.is_a?(Date) && starts_on > today) ? "scheduled" : "active"
    end

    # {to:, reason:} or nil. Recurring budgets without an end never complete; they roll into the next period.
    def self.due(status:, period:, today:, goal_reached: false)
      config = BudgetPeriods.config(period)
      starts_on, ends_on = config[:starts_on], config[:ends_on]
      if status == "scheduled" && starts_on.is_a?(Date) && starts_on <= today
        return {to: "completed", reason: "end_passed"} if ends_on.is_a?(Date) && ends_on < today
        return {to: "active", reason: "start_reached"}
      end
      if %w[active paused].include?(status)
        return {to: "completed", reason: "goal_reached"} if config[:kind] == "until_goal_reached" && goal_reached
        return {to: "completed", reason: "end_passed"} if ends_on.is_a?(Date) && ends_on < today
      end
      nil
    end

    def self.counts_in_active_totals?(status) = status.to_s == "active"
    def self.alerts_enabled?(status) = status.to_s == "active"
    def self.tracks_transactions?(status) = %w[active paused completed].include?(status.to_s)
    def self.plan_editable?(status) = %w[draft scheduled active paused].include?(status.to_s)

    # The period config of a persisted budget: its own period_config (once the migration in
    # docs/handoff/budget-engine/migrations lands) or the legacy period with the book's month start.
    def self.period_config(budget, month_start_day = 1)
      stored = budget.has_attribute?(:period_config) ? budget[:period_config].presence : nil
      config = stored ? BudgetPeriods.config(stored) : BudgetPeriods.from_legacy(budget.period, month_start_day)
      # A stored monthly config without its own start day follows the book, like a legacy monthly budget.
      config[:month_start_day] ||= month_start_day.to_i.clamp(1, 28) if config[:kind] == "month"
      config[:starts_on] ||= budget[:starts_on] if budget.has_attribute?(:starts_on) && budget[:starts_on]
      config[:ends_on] ||= budget[:ends_on] if budget.has_attribute?(:ends_on) && budget[:ends_on]
      config
    end

    def initialize(user, today: user.finance_today)
      @user, @today = user, today
    end

    # Apply every due automatic transition for this user's budgets. Returns [{budget_id:, from:, to:, reason:}].
    # Idempotent: a budget whose transition already happened has nothing due the second time.
    # goal_reached: ->(budget) { true/false } (until_goal_reached budgets; default: never reached).
    def apply_due(goal_reached: ->(_budget) { false }, actions: BudgetActions.new(@user))
      month_start = Finance::Book.default_for(@user).month_start_day
      @user.finance_budgets.where(status: %w[scheduled active paused]).order(:id).filter_map do |budget|
        transition = self.class.due(status: budget.status, period: self.class.period_config(budget, month_start), today: @today,
          goal_reached: goal_reached.call(budget))
        next unless transition
        next if transition[:reason] == "start_reached" && automation(budget)["activate_on_start"] == false
        from = budget.status
        ok = actions.transition_status(budget.id, status: transition[:to], reason: "#{AUTOMATION_PREFIX}#{transition[:reason]}").ok
        {budget_id: budget.id, from: from, to: transition[:to], reason: transition[:reason]} if ok
      end
    end

    private

    def automation(budget)
      budget.has_attribute?(:automation) ? budget[:automation].to_h : {}
    end
  end
end
