module Ai
  # Aggregate only this task's reservations and this owner's settled evidence.
  module TaskUsage
    module_function

    def summary(user, event_ids, token_breakdown: false)
      ids = event_ids.uniq
      rows = user.ai_usage_events.where(id: ids).to_a
      settled = rows.size == ids.size && rows.none? { |row| row.status == "reserved" }
      attempts_known = settled && rows.all? { |row| !row.provider_attempts.nil? }
      tokens_known = attempts_known && rows.all? { |row| row.provider_attempts.zero? || (row.provider_attempts == 1 && row.usage_reported) }
      all_actual = attempts_known && rows.all? { |row| row.provider_attempts.zero? || (row.provider_attempts == 1 && !row.actual_cost_micros.nil?) }
      costs = rows.map do |row|
        case row.provider_attempts
        when 0 then 0
        when 1 then row.actual_cost_micros || row.estimated_cost_micros
        else row.estimated_cost_micros
        end
      end
      amount = costs.sum if attempts_known && costs.none?(&:nil?)
      kind = if amount.nil?
        "unknown"
      elsif all_actual
        "actual"
      else
        "estimated"
      end
      report = {usage_events: rows.size, provider_attempts: (rows.sum(&:provider_attempts) if attempts_known),
                tokens: (rows.sum(&:tokens) if tokens_known), cost_micros: amount, cost_kind: kind}
      if token_breakdown
        report[:input_tokens] = rows.sum(&:input_tokens) if tokens_known
        report[:output_tokens] = rows.sum(&:output_tokens) if tokens_known
      end
      report
    end
  end
end
