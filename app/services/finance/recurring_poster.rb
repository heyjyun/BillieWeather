module Finance
  # Creates the entries of recurring rules (周期记账) that are due, once per rule and date: the
  # (recurring_rule_id, recurring_on, account) unique index makes posting idempotent even if it runs twice.
  class RecurringPoster
    def self.call(user:, today: Date.current, rules: nil, only_on: nil)
      new(user, today).call(rules, only_on: only_on)
    end

    def initialize(user, today)
      @user = user
      @today = today
      @ledger = Ledger.new(user)
    end

    # Returns {posted:, failed: [[rule_name, codes]]}. `only_on` posts exactly that one date for the
    # given rule(s) regardless of recording_method (an explicit "confirm receipt"/"mark as paid" for
    # one occurrence); without it, rules whose recording_method is confirm_before_recording or
    # forecast_only are never posted on the person's own initiative (post_due, or auto_post on page open).
    def call(rules = nil, only_on: nil)
      posted = 0
      failed = []
      (rules || RecurringRule.where(user_id: @user.id, paused: false)).each do |rule|
        next if only_on.nil? && rule.never_auto_post?
        dates = rule.due_dates(@today)
        dates = dates.select { |date| date == only_on } if only_on
        dates.each do |date|
          next if Transaction.where(user_id: @user.id, recurring_rule_id: rule.id, recurring_on: date).exists?
          @ledger.create(rule.template.symbolize_keys.merge(booked_on: date.iso8601), actor: "recurring", origin: "recurring", recurring: [rule, date])
          posted += 1
        rescue Ledger::Invalid => error
          failed << [rule.name, error.codes]
          break
        rescue ActiveRecord::RecordNotUnique
          next
        end
        last = dates.last || (rule.next_on && rule.next_on - 1)
        rule.update_columns(next_on: Domain.next_occurrence(rule.start_on, last, rule.frequency, rule.interval), updated_at: Time.current) if last && failed.none? { |name, _| name == rule.name }
      end
      {posted: posted, failed: failed}
    end
  end
end
