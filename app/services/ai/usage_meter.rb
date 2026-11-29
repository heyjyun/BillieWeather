module Ai
  # Writes the execution audit log / usage meter (Ai::UsageEvent).
  module UsageMeter
    module_function

    def record!(user:, target:, task:, status:, response: nil, error: nil, duration_ms: nil, tool_calls: [])
      input = response&.input_tokens.to_i
      output = response&.output_tokens.to_i
      model = response&.model.presence || target&.model
      provider = target&.provider || "none"
      price_provider = target&.managed? ? "openai" : provider
      cost = target&.local? ? 0 : ModelPrice.cost_micros(provider: price_provider, model: model, input_tokens: input, output_tokens: output)
      UsageEvent.create!(user: user, connection_id: target&.connection&.id, route: target&.route || "managed", provider: provider, model: model,
        task: task.to_s.first(40), status: status, error_code: error&.code&.to_s, input_tokens: input, output_tokens: output, cost_micros: cost,
        billable_to_billieweather: target&.managed? || false, duration_ms: duration_ms, tool_calls: tool_calls.first(20), created_at: Time.current)
    end
  end
end
