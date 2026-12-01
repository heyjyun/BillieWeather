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

    # Accept fixed-family model IDs and explicit provider:model entries. Existing
    # unqualified legacy names retain their original provider identity.
    def self.qualified(value)
      model = value.to_s
      prefix, rest = model.split(":", 2)
      return [prefix, rest] if rest.present? && Managed.provider?(prefix)
      return ["gemini_decisions", model] if model.start_with?("gemini-decision")
      return ["gemini", model] if model.start_with?("gemini-")
      ["openai", model]
    end

    def allows_model?(model, provider: "openai")
      list = Array(allowed_models)
      list.empty? || list.map { |entry| self.class.qualified(entry) }.include?([provider.to_s, model.to_s])
    end
  end
end
