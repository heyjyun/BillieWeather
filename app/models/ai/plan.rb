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

    # The model for a task: routing table first, then the first allowed model, then the server default.
    def model_for(task)
      routed = routing.is_a?(Hash) ? routing[task.to_s].presence : nil
      routed || Array(allowed_models).first.presence || Managed.model
    end

    def allows_model?(model) = Array(allowed_models).empty? || Array(allowed_models).include?(model)
  end
end
