module BillieCommand
  # One understood request of a conversation (docs/architecture/nl-intelligence-engine.md §Conversation). Facts are
  # structured discourse state, never the text:
  #   {"answers" => [{"intent", "metric", "category", "period", "amount", "currency"}], "read_steps" => [steps],
  #    "pending" => {"execution_id", "intent"}, "clarification" => {"question", "operations"}}
  class Turn < ActiveRecord::Base
    self.table_name = "billie_command_turns"
    KINDS = %w[ANSWER ACTION HYBRID CLARIFICATION FOLLOW_UP OTHER].freeze
    TTL = 30.minutes

    belongs_to :user
    belongs_to :command_request, class_name: "BillieCommand::CommandRequest", optional: true

    validates :kind, inclusion: {in: KINDS}
    validates :position, numericality: {only_integer: true, greater_than_or_equal_to: 1}

    scope :live, -> { where("expires_at > ?", Time.current) }
  end
end
