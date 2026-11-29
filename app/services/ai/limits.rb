module Ai
  # The person's own monthly maximums (tokens and estimated spend, across every provider). Checked
  # before each request; the request that crosses a limit completes, the next one is refused.
  module Limits
    module_function

    def month_usage(user, now: Time.current)
      events = user.ai_usage_events.since(now.beginning_of_month).where(status: "ok")
      {tokens: events.sum("input_tokens + output_tokens").to_i, cost_micros: events.sum(:cost_micros).to_i, requests: events.count}
    end

    def check!(user, preference)
      return if preference.monthly_token_limit.nil? && preference.monthly_spend_limit_micros.nil?
      usage = month_usage(user)
      raise Error, :limit_reached if preference.monthly_token_limit && usage[:tokens] >= preference.monthly_token_limit
      raise Error, :limit_reached if preference.monthly_spend_limit_micros && usage[:cost_micros] >= preference.monthly_spend_limit_micros
    end
  end
end
