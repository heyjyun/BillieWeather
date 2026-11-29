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
      return if preference.monthly_token_limit.nil? && preference.monthly_spend_limit_micros.nil?
      usage = UsageEvent.allowance_usage(user.ai_usage_events.since(now.beginning_of_month).chargeable)
      check_limit!(preference.monthly_token_limit, usage[:tokens], proposed&.fetch(:tokens))
      check_limit!(preference.monthly_spend_limit_micros, usage[:cost_micros], proposed&.fetch(:cost_micros))
      raise Error, :blocked_by_policy if proposed && preference.monthly_spend_limit_micros && proposed[:cost_micros].nil?
    end

    def check_limit!(limit, used, proposed = nil)
      return if limit.nil?
      raise Error, :limit_reached if proposed ? used + proposed > limit : used >= limit
    end
  end
end
