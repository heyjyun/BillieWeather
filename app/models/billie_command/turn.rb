module BillieCommand
  # One understood request of a conversation (docs/architecture/nl-intelligence-engine.md §Conversation). Facts are
  # structured discourse state, never the text:
  #   {"answers" => [{"intent", "metric", "category", "query", "period", "amount", "currency"}], "read_steps" => [steps],
  #    "pending" => {"execution_id", "intent"}, "clarification" => {"question", "operations"}, "epoch" => Integer}
  #
  # Lifecycle (policy, not architecture):
  # - TTL: BILLIE_COMMAND_CONVERSATION_TTL_MINUTES (default 30, clamped to 1..1440). An expired turn is never read;
  #   Conversation::Store prunes the person's expired rows on write, and the daily retention job
  #   (Observability::Retention) deletes every expired row.
  # - Data epoch: a turn is readable only while the person's finance data epoch (users.finance_categories_seeded_at,
  #   cleared by Finance::DataDeletion and set again by the next seeding) is the one it was recorded under. So after
  #   "Delete my financial data" nothing said before it can be recovered through conversation context, even before
  #   the row itself is removed.
  # - Reset: Conversation::Store#reset! deletes a conversation and cancels its pending preview.
  class Turn < ActiveRecord::Base
    self.table_name = "billie_command_turns"
    KINDS = %w[ANSWER ACTION HYBRID CLARIFICATION FOLLOW_UP OTHER].freeze
    DEFAULT_TTL_MINUTES = 30
    TTL_RANGE = (1..1440)

    belongs_to :user
    belongs_to :command_request, class_name: "BillieCommand::CommandRequest", optional: true

    validates :kind, inclusion: {in: KINDS}
    validates :position, numericality: {only_integer: true, greater_than_or_equal_to: 1}

    scope :live, ->(now = Time.current) { where("expires_at > ?", now) }

    def self.ttl(env: ENV)
      minutes = Integer(env.fetch("BILLIE_COMMAND_CONVERSATION_TTL_MINUTES", DEFAULT_TTL_MINUTES).to_s, exception: false) || DEFAULT_TTL_MINUTES
      minutes.clamp(TTL_RANGE.min, TTL_RANGE.max).minutes
    end

    # The person's current finance data epoch (nil until the default categories are seeded).
    def self.epoch_for(user_id)
      User.where(id: user_id).pick(:finance_categories_seeded_at)&.to_i
    end
  end
end
