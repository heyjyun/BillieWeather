module Ai
  # BillieWeather AI allowances: what the person's plan includes this period. Allowances are set
  # by administrators per plan; nil (or 0 for a rate) means the plan sets no limit of that kind.
  module Entitlements
    module_function

    def plan_for(user) = Subscription.for(user).effective_plan

    def period_usage(user, now: Time.current)
      start = Subscription.for(user).period_start(now: now)
      events = user.ai_usage_events.where(route: "managed").since(start).settled.chargeable
      {since: start, tokens: events.sum("input_tokens::bigint + output_tokens").to_i, requests: events.count, cost_micros: events.sum(:cost_micros).to_i}
    end

    def check!(user, target, now: Time.current, proposed: nil)
      # The owner's temporary open-access window: every registered person, no plan requirement (Ai::AccessPolicy).
      return if AccessPolicy.open?(now)
      subscription = Subscription.for(user)
      plan = subscription.effective_plan(now: now)
      raise Error, :blocked_by_policy unless plan.active && plan.allows_model?(target.model, provider: target.processor)
      # No Production-only prerequisites: a plan without a spending cap, or a model without a stored price, still
      # runs. Prices come from Ai::PricingRegistry; caps and allowances are optional administrative settings.
      events = user.ai_usage_events.where(route: "managed").chargeable
      if plan.requests_per_minute.to_i.positive?
        recent = events.since(now - 1.minute).count
        raise Error, :rate_limited if recent >= plan.requests_per_minute
      end
      return if plan.monthly_token_allowance.nil? && plan.monthly_request_allowance.nil? && plan.monthly_cost_cap_micros.nil?
      usage = UsageEvent.allowance_usage(events.since(subscription.period_start(now: now)))
      Limits.check_limit!(plan.monthly_token_allowance, usage[:tokens], proposed&.fetch(:tokens))
      Limits.check_limit!(plan.monthly_request_allowance, usage[:requests], 1)
      Limits.check_limit!(plan.monthly_cost_cap_micros, usage[:cost_micros], proposed&.fetch(:cost_micros))
      raise Error, :blocked_by_policy if proposed && plan.monthly_cost_cap_micros && proposed[:cost_micros].nil? && PricingRegistry.block_unpriced?
    end
  end
end
