module Finance
  class Insight < ActiveRecord::Base
    self.table_name = "finance_insights"

    # loan_servicing: Finance::Financing::LoanServicing's interim store (one versioned document per loan) until its
    # dedicated tables can be migrated; never shown as an insight (every insight query is kind-scoped).
    KINDS = %w[general tax loan_servicing].freeze

    MANAGED_SOURCES = %w[openai gemini].freeze

    # Financial Intelligence Center card lifecycle (migration 20261203210000). "category" is the
    # domain area shown on the card; distinct from `kind`, which is the pre-existing analysis mode.
    CATEGORIES = %w[financial_health cash_flow spending budget recurring accounts fixed_assets debt
      tax self_employment goals data_quality savings].freeze
    PRIORITIES = %w[high medium low].freeze
    ACTION_STATES = %w[new reviewed action_initiated action_completed action_failed deferred dismissed restored].freeze
    OUTCOME_STATES = %w[pending observed verified].freeze
    # An insight never claims a verified financial outcome on its own: only CloudLearning/outcome
    # verification jobs that checked subsequent financial data may write "verified" (see
    # Finance::InsightOutcomes). Dismissal, inactivity or a deferred action must never move this state.

    belongs_to :user
    # DB-level on_delete: :cascade already handles deletion (see finance_insight_events' migration); no
    # `dependent:` needed here.
    has_many :insight_events, class_name: "Finance::InsightEvent", inverse_of: :insight

    validates :source, inclusion: {in: ["rules", *MANAGED_SOURCES]}
    validates :kind, inclusion: {in: KINDS}
    validates :category, inclusion: {in: CATEGORIES}, allow_nil: true
    validates :priority, inclusion: {in: PRIORITIES}
    validates :action_state, inclusion: {in: ACTION_STATES}
    validates :outcome_state, inclusion: {in: OUTCOME_STATES}
    validates :confidence, numericality: {greater_than_or_equal_to: 0, less_than_or_equal_to: 1}, allow_nil: true
    validates :generated_at, presence: true
    validate :content_is_an_object

    scope :managed, -> { where(source: MANAGED_SOURCES) }
    def managed? = MANAGED_SOURCES.include?(source)

    scope :latest_first, -> { order(generated_at: :desc, id: :desc) }
    scope :general, -> { where(kind: "general") }
    scope :tax, -> { where(kind: "tax") }

    # Cards: visible, individually actionable insights. loan_servicing rows are an internal document
    # store (see KINDS comment above) and are never cards.
    scope :cards, -> { where.not(kind: "loan_servicing") }
    scope :active, -> { cards.where.not(action_state: %w[dismissed]) }
    scope :by_priority, -> { order(Arel.sql("CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END"), generated_at: :desc) }

    # Insight History filtering (category/priority/action/outcome/date). Feedback filtering is not here:
    # ratings live in Finance::AssistantFeedback's per-profile JSON, not on this row, so the controller
    # filters by feedback after loading — the per-user row count makes that cheap enough to skip a join.
    scope :in_category, ->(category) { category.present? ? where(category: category) : all }
    scope :with_priority, ->(priority) { priority.present? ? where(priority: priority) : all }
    scope :with_action_state, ->(state) { state.present? ? where(action_state: state) : all }
    scope :with_outcome_state, ->(state) { state.present? ? where(outcome_state: state) : all }
    scope :generated_since, ->(time) { time.present? ? where(generated_at: time..) : all }
    scope :generated_until, ->(time) { time.present? ? where(generated_at: ..time) : all }

    # Only a validated confidence mechanism may populate `confidence`; render it only when present.
    def confidence_meaningful? = confidence.present?

    private

    def content_is_an_object
      errors.add(:content, :object_required) unless content.is_a?(Hash)
    end
  end
end
