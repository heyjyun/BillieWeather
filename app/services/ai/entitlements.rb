module Ai
  # BillieWeather AI allowances: what the person's plan includes this period. Allowances are set
  # by administrators per plan; nil means the plan sets no limit of that kind.
  module Entitlements
    module_function

    def plan_for(user) = Subscription.for(user).effective_plan

    def period_usage(user, now: Time.current)
      start = Subscription.for(user).period_start(now: now)
      events = user.ai_usage_events.where(route: "managed", status: "ok").since(start)
      {since: start, tokens: events.sum("input_tokens + output_tokens").to_i, requests: events.count, cost_micros: events.sum(:cost_micros).to_i}
    end

    def check!(user, target, now: Time.current)
      plan = plan_for(user)
      raise Error, :blocked_by_policy unless plan.active && plan.allows_model?(target.model)
      if plan.requests_per_minute
        recent = user.ai_usage_events.where(route: "managed").where.not(status: "blocked").since(now - 1.minute).count
        raise Error, :rate_limited if recent >= plan.requests_per_minute
      end
      return if plan.monthly_token_allowance.nil? && plan.monthly_request_allowance.nil? && plan.monthly_cost_cap_micros.nil?
      usage = period_usage(user, now: now)
      raise Error, :limit_reached if plan.monthly_token_allowance && usage[:tokens] >= plan.monthly_token_allowance
      raise Error, :limit_reached if plan.monthly_request_allowance && usage[:requests] >= plan.monthly_request_allowance
      raise Error, :limit_reached if plan.monthly_cost_cap_micros && usage[:cost_micros] >= plan.monthly_cost_cap_micros
    end
  end
end
