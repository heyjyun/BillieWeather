module BillieCommand
  # The server's record of one validated command plan: what the person was shown (preview), what
  # their confirmation binds to (plan_digest, record_versions, expires_at), the idempotency key, the
  # committed result and, for a limited time, what Undo needs.
  class CommandExecution < ActiveRecord::Base
    self.table_name = "billie_command_executions"

    STATUSES = %w[awaiting_clarification awaiting_confirmation executing committed completed failed cancelled expired undone].freeze

    belongs_to :user
    belongs_to :command_request, class_name: "BillieCommand::CommandRequest", inverse_of: :executions

    validates :status, inclusion: {in: STATUSES}
    validates :risk, :plan_digest, :idempotency_key, :expires_at, presence: true

    scope :owned_by, ->(user) { where(user_id: user.id) }

    def terminal? = %w[completed failed cancelled expired undone].include?(status)
  end
end
