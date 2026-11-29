module Ai
  # Execution audit log and usage meter: one append-only row per AI request (completed, failed or
  # refused by policy). Holds no prompt or answer text, only what ran, where, and what it cost.
  class UsageEvent < ActiveRecord::Base
    self.table_name = "ai_usage_events"

    ROUTES = %w[managed own local].freeze
    STATUSES = %w[ok error blocked].freeze

    belongs_to :user
    validates :route, inclusion: {in: ROUTES}
    validates :status, inclusion: {in: STATUSES}
    validates :task, :provider, presence: true

    scope :since, ->(time) { where(created_at: time..) }
    scope :newest_first, -> { order(created_at: :desc, id: :desc) }

    def readonly? = persisted?

    def tokens = input_tokens + output_tokens
  end
end
