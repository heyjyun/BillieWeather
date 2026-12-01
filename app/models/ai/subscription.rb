module Ai
  # A person's BillieWeather AI plan. No row = Free. Paid plans are only ever assigned by an
  # administrator or a billing provider callback (none is active: Ai::Billing).
  class Subscription < ActiveRecord::Base
    self.table_name = "ai_subscriptions"

    STATUSES = %w[active trialing past_due canceled expired].freeze

    belongs_to :user
    validates :status, inclusion: {in: STATUSES}
    validates :plan_key, presence: true

    def self.for(user) = find_by(user_id: user.id) || new(user: user, plan_key: Plan::FREE, status: "active")

    # The plan that applies now. A canceled subscription keeps its plan until the period ends; past
    # due, expired or ended subscriptions fall back to Free.
    def effective_plan(now: Time.current)
      return Plan.free if plan_key == Plan::FREE
      in_period = (!current_period_start || current_period_start <= now) && (!current_period_end || current_period_end > now)
      usable = (%w[active trialing].include?(status) || (status == "canceled" && cancel_at_period_end)) && in_period
      (usable && Plan.find_by(key: plan_key, active: true)) || Plan.free
    end

    def period_start(now: Time.current)
      start = current_period_start if current_period_end.nil? || current_period_end > now
      start || now.beginning_of_month
    end

    def renewal_state(now: Time.current)
      return "free" if plan_key == Plan::FREE
      return "ended" if current_period_end && current_period_end <= now
      return "ends_at_period_end" if cancel_at_period_end && %w[active trialing canceled].include?(status)
      status
    end

    def cancel!(now: Time.current)
      with_lock do
        return false if plan_key == Plan::FREE || !%w[active trialing].include?(status) || !current_period_end || current_period_end <= now
        update!(cancel_at_period_end: true, canceled_at: now)
      end
    end

    def resume!
      with_lock do
        return false unless cancel_at_period_end && current_period_end && current_period_end > Time.current && %w[active trialing canceled].include?(status)
        # Older manual cancellations stored "canceled". A provider-ended subscription can
        # only be reactivated by its provider.
        return false if status == "canceled" && billing_provider != "manual"
        update!(cancel_at_period_end: false, canceled_at: nil, status: (status == "canceled") ? "active" : status)
      end
    end
  end
end
