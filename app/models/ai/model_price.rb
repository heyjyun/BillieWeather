module Ai
  # What a model costs, in micro-dollars per million tokens, set by administrators. `managed` marks
  # models BillieWeather AI may route to.
  class ModelPrice < ActiveRecord::Base
    self.table_name = "ai_model_prices"

    validates :provider, :model, presence: true
    validates :model, uniqueness: {scope: :provider}, length: {maximum: 120}
    validates :input_micros_per_mtok, :output_micros_per_mtok, numericality: {greater_than_or_equal_to: 0, only_integer: true}

    validates :billing_unit, inclusion: {in: %w[decisions]}, allow_nil: true
    validates :micros_per_unit, numericality: {only_integer: true, greater_than_or_equal_to: 0, less_than_or_equal_to: 2_147_483_647}, allow_nil: true

    def self.unit_cost(provider, model, unit, quantity)
      return unless unit == "decisions" && quantity.is_a?(Integer) && quantity >= 0
      price = find_by(provider: provider, model: model, active: true, billing_unit: unit)&.micros_per_unit
      price ||= Integer(ENV.fetch("BILLIE_AI_S1_DECISION_PRICE_MICROS", ""), exception: false) if provider == "typesafe"
      price * quantity if price && price.between?(0, 2_147_483_647)
    end

    def self.cost_micros(provider:, model:, input_tokens:, output_tokens:)
      price = find_by(provider: provider, model: model, active: true)
      price&.estimate_micros(input_tokens, output_tokens)
    end

    def estimate_micros(input_tokens, output_tokens)
      ((input_tokens * input_micros_per_mtok) + (output_tokens * output_micros_per_mtok) + 999_999) / 1_000_000
    end
  end
end
