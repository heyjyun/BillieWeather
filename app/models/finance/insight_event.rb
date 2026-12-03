module Finance
  class InsightEvent < ActiveRecord::Base
    self.table_name = "finance_insight_events"

    KINDS = %w[displayed opened evidence_reviewed action_initiated action_completed action_failed
      deferred dismissed restored outcome_observed outcome_verified].freeze

    # These never imply anything about correctness on their own: a dismissal, a deferral or plain
    # inactivity must never be read as evidence an insight was wrong (see Insight#outcome_state).
    NEUTRAL_KINDS = %w[deferred dismissed restored].freeze

    belongs_to :user
    belongs_to :insight, class_name: "Finance::Insight"

    validates :kind, inclusion: {in: KINDS}
    validates :occurred_at, presence: true

    scope :latest_first, -> { order(occurred_at: :desc, id: :desc) }

    def self.record!(insight, kind, metadata: {}, occurred_at: Time.current)
      create!(user_id: insight.user_id, insight: insight, kind: kind, metadata: metadata, occurred_at: occurred_at)
    end
  end
end
