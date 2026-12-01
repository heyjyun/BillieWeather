module Finance
  module ForecastEvaluation
    DATASET = "synthetic-forecast-v1"
    METHODS = %w[compare_periods review_baseline].freeze
    SIGNALS = %w[overforecast underforecast mixed].freeze

    module_function

    def fixture
      JSON.parse(Rails.root.join("packages/finance-core/fixtures/expected/learning-series.json").read)
    end

    def run(user)
      task = Ai::Tasks::ADVANCED_INSIGHTS
      target = Ai::Router.candidates(user, task).first
      raise Ai::Error, :not_configured unless target&.managed?
      schema = {type: "object", properties: {method: {type: "string", enum: METHODS}, signal: {type: "string", enum: SIGNALS}},
                required: %w[method signal], additionalProperties: false}
      request = Ai::Request.new(task: task, instructions: "Interpret forecast errors. Bias is baseline minus actual. Choose a method and signal.",
        messages: [{role: "user", content: fixture.to_json}], schema: {name: "forecast_evaluation", schema: schema}, max_output_tokens: 64, timeout: 12)
      response = Ai::Gateway.complete(user: user, request: request, target: target).response
      answer = response.json
      raise Ai::Error, :invalid_result unless response.completed? && answer.is_a?(Hash) && answer.keys.sort == %w[method signal] &&
        METHODS.include?(answer["method"]) && SIGNALS.include?(answer["signal"])
      answer
    end
  end
end
