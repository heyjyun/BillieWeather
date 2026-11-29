module Ai
  # What a model costs, in micro-dollars per million tokens, set by administrators. `managed` marks
  # models BillieWeather AI may route to.
  class ModelPrice < ActiveRecord::Base
    self.table_name = "ai_model_prices"

    validates :provider, :model, presence: true
    validates :model, uniqueness: {scope: :provider}, length: {maximum: 120}
    validates :input_micros_per_mtok, :output_micros_per_mtok, numericality: {greater_than_or_equal_to: 0, only_integer: true}

    def self.cost_micros(provider:, model:, input_tokens:, output_tokens:)
      price = find_by(provider: provider, model: model, active: true)
      price&.estimate_micros(input_tokens, output_tokens)
    end

    def estimate_micros(input_tokens, output_tokens)
      ((input_tokens * input_micros_per_mtok) + (output_tokens * output_micros_per_mtok) + 999_999) / 1_000_000
    end
  end
end
