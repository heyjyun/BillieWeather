module Ai
  # A BillieWeather AI plan. Names, prices, allowances, models and routing are set by administrators
  # (/supportadmin/ai); nil means "not configured". Paid plans stay inactive until an administrator
  # sets them up, and no code path charges anyone (Ai::Billing).
  class Plan < ActiveRecord::Base
    self.table_name = "ai_plans"

    FREE = "free"
    DEFAULTS = [
      {key: FREE, name: "Free", position: 0, active: true},
      {key: "ai_plus", name: "AI Plus", position: 1, active: false},
      {key: "ai_pro", name: "AI Pro", position: 2, active: false}
    ].freeze

    validates :key, presence: true, uniqueness: true, format: {with: /\A[a-z0-9_]{2,30}\z/}
    validates :name, presence: true, length: {maximum: 40}
    validates :price_cents, :monthly_token_allowance, :monthly_request_allowance, :monthly_cost_cap_micros, :requests_per_minute,
      numericality: {greater_than_or_equal_to: 0, only_integer: true}, allow_nil: true

    scope :ordered, -> { order(:position, :id) }

    def self.ensure_defaults!
      DEFAULTS.each { |attributes| find_or_create_by!(key: attributes[:key]) { |plan| plan.assign_attributes(attributes) } }
    rescue ActiveRecord::RecordNotUnique
      retry
    end

    def self.free = find_by(key: FREE) || (ensure_defaults! && find_by!(key: FREE))

    def paid? = price_cents.to_i.positive?

    # Routing values and allowed models name a model of BillieWeather AI's OpenAI account ("gpt-x"), or
    # of another managed provider ("anthropic:claude-x", "gemini:gemini-x"). Returns [provider, model].
    def self.qualified(value)
      prefix, rest = value.to_s.split(":", 2)
      (rest.present? && Managed.provider?(prefix)) ? [prefix, rest] : ["openai", value.to_s]
    end

    # The model a managed provider uses for a task: the routing table first, then the plan's first
    # allowed model for that provider, then the provider's server default.
    def model_for(task, provider: "openai")
      routed = routing.is_a?(Hash) ? routing[task.to_s].presence : nil
      routed = self.class.qualified(routed) if routed
      return routed.last if routed && routed.first == provider
      allowed = Array(allowed_models).map { |entry| self.class.qualified(entry) }.find { |entry| entry.first == provider }
      allowed&.last.presence || Managed.tier_model(provider, task) || Managed.model_for(provider)
    end

    # The provider an administrator routed a task to ("chat=anthropic:claude-x"), or nil.
    def preferred_provider(task)
      routed = routing.is_a?(Hash) ? routing[task.to_s].presence : nil
      return nil unless routed
      provider, = self.class.qualified(routed)
      (provider == "openai" && !routed.start_with?("openai:")) ? nil : provider
    end

    def allows_model?(model, provider: "openai")
      list = Array(allowed_models)
      list.empty? || list.map { |entry| self.class.qualified(entry) }.include?([provider.to_s, model.to_s])
    end
  end
end
