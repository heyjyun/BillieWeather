module Finance
  # Budget notifications and opt-in automation (Budget spec §18). .due is the Ruby twin of dueNotifications in
  # packages/finance-core/src/budget/notifications.ts (same kinds, defaults, thresholds and dedupe keys).
  # #evaluate computes a budget's current numbers (Finance::BudgetHistory) and stores only new events; the
  # unique (user_id, dedupe_key) index makes repeated evaluation a no-op. Notifications never change a plan.
  class BudgetNotifications
    KINDS = Domain::BUDGET_NOTIFICATION_KINDS
    DEFAULTS = {
      "enabled" => true,
      "kinds" => {"approaching_limit" => true, "over_limit" => true, "forecast_over" => true, "deadline_upcoming" => true,
                  "recurring_upcoming" => false, "savings_milestone" => true, "funding_shortfall" => true, "period_review" => true},
      "approaching_thresholds" => [80], "savings_milestones" => [25, 50, 75, 100], "deadline_lead_days" => 3, "recurring_lead_days" => 3
    }.freeze
    ALIASES = {"approachingThresholds" => "approaching_thresholds", "savingsMilestones" => "savings_milestones",
               "deadlineLeadDays" => "deadline_lead_days", "recurringLeadDays" => "recurring_lead_days"}.freeze
    AUTOMATION_DEFAULTS = {"auto_renew" => false, "copy_allocations" => true, "activate_on_start" => true}.freeze

    def self.preferences(input)
      raw = (input || {}).to_h.deep_stringify_keys.transform_keys { |key| ALIASES.fetch(key, key) }
      DEFAULTS.merge(raw.slice(*DEFAULTS.keys)).merge("kinds" => DEFAULTS["kinds"].merge(raw["kinds"].to_h))
    end

    def self.automation(input)
      raw = (input || {}).to_h.stringify_keys.transform_keys(&:underscore)
      AUTOMATION_DEFAULTS.merge(raw.slice(*AUTOMATION_DEFAULTS.keys))
    end

    def self.problems(input)
      raw = (input || {}).to_h.deep_stringify_keys.transform_keys { |key| ALIASES.fetch(key, key) }
      percent = ->(v) { v.is_a?(Integer) && v.between?(1, 100) }
      found = []
      found << "threshold_invalid" if raw.key?("approaching_thresholds") && !(raw["approaching_thresholds"].is_a?(Array) && raw["approaching_thresholds"].size <= 5 && raw["approaching_thresholds"].all?(&percent))
      found << "threshold_invalid" if raw.key?("savings_milestones") && !(raw["savings_milestones"].is_a?(Array) && raw["savings_milestones"].size <= 10 && raw["savings_milestones"].all?(&percent))
      %w[deadline_lead_days recurring_lead_days].each do |key|
        found << "lead_days_invalid" if raw.key?(key) && !(raw[key].is_a?(Integer) && raw[key].between?(0, 60))
      end
      found << "kind_invalid" if raw["kinds"].is_a?(Hash) && (raw["kinds"].keys - KINDS).any?
      found.uniq
    end

    # input: {budget_id:, status:, window: {from:, to:}, today:, available:, spent:, projected_spent:,
    #         upcoming_recurring: [{id:, date:, amount:}], goal: {target:, current:, target_date:}, funding_shortfall:}
    # Returns [{kind:, dedupe_key:, threshold:, amount:, date:}] not in `already_sent`.
    def self.due(input, preferences = nil, already_sent = [])
      prefs = self.preferences(preferences)
      return [] unless prefs["enabled"] && BudgetLifecycle.alerts_enabled?(input[:status])
      sent = already_sent.to_set
      window, today = input[:window], input[:today]
      base = "budget:#{input[:budget_id]}:#{BudgetPeriods.key(window)}"
      due = []
      push = ->(item) { due << item if prefs["kinds"][item[:kind]] && !sent.include?(item[:dedupe_key]) && due.none? { |d| d[:dedupe_key] == item[:dedupe_key] } }
      available, spent = input[:available].to_d, input[:spent].to_d
      utilization = available.positive? ? spent / available * 100 : nil
      over = available.positive? ? spent > available : (spent.positive? && available.zero?)
      if over
        push.call({kind: "over_limit", dedupe_key: "#{base}:over_limit", amount: spent - available})
      elsif utilization
        thresholds = Array(prefs["approaching_thresholds"]).map(&:to_i)
        highest = thresholds.sort.select { |t| t < 100 && utilization >= t }.last
        if highest && thresholds.none? { |t| t >= highest && sent.include?("#{base}:approaching_limit:#{t}") }
          push.call({kind: "approaching_limit", dedupe_key: "#{base}:approaching_limit:#{highest}", threshold: highest})
        end
        projected = input[:projected_spent]
        push.call({kind: "forecast_over", dedupe_key: "#{base}:forecast_over", amount: projected.to_d - available}) if projected && projected.to_d > available
      end
      lead = prefs["deadline_lead_days"].to_i
      [window[:to], input.dig(:goal, :target_date)].compact.each do |deadline|
        push.call({kind: "deadline_upcoming", dedupe_key: "budget:#{input[:budget_id]}:deadline:#{deadline.iso8601}", date: deadline}) if deadline >= today && deadline - lead <= today
      end
      Array(input[:upcoming_recurring]).each do |item|
        if item[:date] >= today && item[:date] - prefs["recurring_lead_days"].to_i <= today
          push.call({kind: "recurring_upcoming", dedupe_key: "budget:#{input[:budget_id]}:recurring:#{item[:id]}:#{item[:date].iso8601}", date: item[:date], amount: item[:amount]})
        end
      end
      goal = input[:goal]
      if goal && goal[:target].to_d.positive?
        progress = goal[:current].to_d / goal[:target].to_d * 100
        reached = Array(prefs["savings_milestones"]).map(&:to_i).select { |m| progress >= m }.max
        push.call({kind: "savings_milestone", dedupe_key: "budget:#{input[:budget_id]}:milestone:#{reached}", threshold: reached}) if reached
      end
      push.call({kind: "funding_shortfall", dedupe_key: "#{base}:funding_shortfall", amount: input[:funding_shortfall]}) if input[:funding_shortfall].to_d.positive?
      push.call({kind: "period_review", dedupe_key: "#{base}:period_review", date: window[:to]}) if window[:to] && today > window[:to]
      due
    end

    def initialize(user, today: user.finance_today, history: nil)
      @user, @today = user, today
      @history = history || BudgetHistory.new(user, today: today)
    end

    # Evaluate one budget and store new notification events. Returns the created rows (empty when nothing is new
    # or when the notifications table is not migrated yet).
    def evaluate(budget, upcoming_recurring: [])
      return [] unless BudgetNotification.available?
      current = @history.current(budget)
      return [] unless current
      goal = (budget.goal && budget.method_inputs.key?("contributed")) ? {target: budget.goal.target_amount, current: budget.method_inputs["contributed"].to_d, target_date: budget.goal.target_date} : nil
      input = {budget_id: budget.id, status: budget.status, window: {from: current[:from], to: current[:to]}, today: @today,
               available: current[:available], spent: current[:spent], projected_spent: current.dig(:forecast, :projected_spent),
               upcoming_recurring: upcoming_recurring, goal: goal}
      prefs = budget.has_attribute?(:notification_preferences) ? budget[:notification_preferences] : nil
      sent = BudgetNotification.where(user_id: @user.id, budget_id: budget.id).pluck(:dedupe_key)
      self.class.due(input, prefs, sent).filter_map do |item|
        BudgetNotification.create!(user: @user, budget: budget, kind: item[:kind], dedupe_key: item[:dedupe_key], period_starts_on: current[:from],
          payload: item.except(:kind, :dedupe_key).transform_values { |v| v.is_a?(BigDecimal) ? v.to_s("F") : v.as_json })
      rescue ActiveRecord::RecordNotUnique
        nil
      end
    end
  end
end
