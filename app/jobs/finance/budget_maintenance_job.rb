module Finance
  # Scheduled budget maintenance (Budget spec §7 period history, §12 automatic lifecycle, §18 notifications).
  # For each person with live budgets, on that person's own today (User#finance_today):
  # 1. Finance::BudgetLifecycle#apply_due: scheduled start reached → active, end passed → completed, an
  #    until_goal_reached budget whose goal is reached → completed. Each move goes through
  #    BudgetActions#transition_status, so it is locked, guarded by BudgetLifecycle.check and recorded as a
  #    revision with reason "automation:<rule>"; a budget whose plan is incomplete is left alone.
  # 2. For every budget that still tracks transactions (active, paused, completed):
  #    Finance::BudgetHistory#restate_closed_periods appends a versioned Finance::BudgetPeriodRestatement when the
  #    ledger now disagrees with a closed period (late statement, corrected entry); the closed row is never
  #    edited. Then #close_due_periods writes one immutable finance_budget_periods row per finished window that
  #    Finance::BudgetClosePolicy lets close, chaining rollover from the effective figures.
  # 3. Finance::BudgetNotifications#evaluate for active budgets only (paused, draft, scheduled, completed and
  #    archived budgets never alert).
  # Nothing else is written: no transaction, balance or plan amount changes. Every step is idempotent (the
  # transition is no longer due, unique (budget_id, starts_on) periods, unique (budget_period_id, version)
  # restatements written under the budget's row lock, unique (user_id, dedupe_key) notifications), so a rerun
  # or an overlapping run is a no-op. One person's failure does not stop the
  # others; the run raises at the end so the scheduler retries.
  #
  # Run with `rake finance:budget_maintenance` (a Production schedule, e.g. Cloud Scheduler, is a separate owner-approved release item).
  # Never triggered from page loads.
  class BudgetMaintenanceJob < ApplicationJob
    queue_as :low

    LIVE = %w[scheduled active paused].freeze
    TRACKING = %w[active paused completed].freeze

    def perform(user_id = nil)
      owners = Finance::Budget.where(status: LIVE + TRACKING).select(:user_id)
      users = User.where(id: owners)
      users = users.where(id: user_id) if user_id
      totals = {users: 0, transitions: 0, restatements: 0, closed_periods: 0, notifications: 0, failures: 0}
      users.find_each do |user|
        result = self.class.maintain(user)
        totals[:users] += 1
        totals[:transitions] += result[:transitions].size
        totals[:restatements] += result[:restatements]
        totals[:closed_periods] += result[:closed_periods]
        totals[:notifications] += result[:notifications]
      rescue => error
        totals[:failures] += 1
        Rails.logger.error("Budget maintenance for user #{user.id} failed (#{error.class})")
      end
      raise "budget maintenance: #{totals[:failures]} people need retry" if totals[:failures].positive?
      totals
    end

    # One person's maintenance. Returns {transitions: [...], restatements: n, closed_periods: n, notifications: n}.
    def self.maintain(user, today: user.finance_today, policy: BudgetClosePolicy.current)
      transitions = BudgetLifecycle.new(user, today: today).apply_due(goal_reached: ->(budget) { budget.goal_reached?(today) })
      history = BudgetHistory.new(user, today: today, policy: policy)
      tracking = user.finance_budgets.where(status: TRACKING).order(:id).to_a
      # Corrections first, so a period closing in this run takes its carry from corrected figures.
      restated = tracking.sum { |budget| history.restate_closed_periods(budget).size }
      closed = tracking.sum { |budget| history.close_due_periods(budget).size }
      notifier = BudgetNotifications.new(user, today: today, history: history)
      notified = user.finance_budgets.where(status: "active").order(:id).sum { |budget| notifier.evaluate(budget).size }
      {transitions: transitions, restatements: restated, closed_periods: closed, notifications: notified}
    end
  end
end
