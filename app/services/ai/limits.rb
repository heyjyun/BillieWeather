module Ai
  # The person's monthly maximums across every approved provider. Admission includes in-flight
  # reservations and conservative estimates for requests with missing usage.
  module Limits
    module_function

    def month_usage(user, now: Time.current)
      events = user.ai_usage_events.since(now.beginning_of_month).settled.chargeable
      {tokens: events.sum("input_tokens::bigint + output_tokens").to_i, cost_micros: events.sum(:cost_micros).to_i, requests: events.count}
    end

    def check!(user, preference, proposed: nil, now: Time.current)
      # The owner's temporary open-access window sets aside personal limits (Ai::AccessPolicy).
      return if AccessPolicy.open?(now)
      return if preference.monthly_token_limit.nil? && preference.monthly_spend_limit_micros.nil?
      usage = UsageEvent.allowance_usage(user.ai_usage_events.since(now.beginning_of_month).chargeable)
      check_limit!(preference.monthly_token_limit, usage[:tokens], proposed&.fetch(:tokens))
      check_limit!(preference.monthly_spend_limit_micros, usage[:cost_micros], proposed&.fetch(:cost_micros))
      # Unknown price: the request runs and is tracked by tokens; BILLIE_AI_BLOCK_UNPRICED=1 refuses it instead.
      raise Error, :blocked_by_policy if proposed && preference.monthly_spend_limit_micros && proposed[:cost_micros].nil? && PricingRegistry.block_unpriced?
    end

    def check_limit!(limit, used, proposed = nil)
      return if limit.nil?
      raise Error, :limit_reached if proposed ? used + proposed > limit : used >= limit
    end
  end
end
