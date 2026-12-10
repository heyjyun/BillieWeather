module BillieCommand
  # One natural-language command (docs/architecture/billie-command.md §Observability). Operational
  # metadata only: the text itself is kept (encrypted) only when BILLIE_COMMAND_RAW_RETENTION_DAYS
  # allows it, and is erased at raw_expires_at by BillieCommand::Retention.
  class CommandRequest < ActiveRecord::Base
    self.table_name = "billie_command_requests"

    STATUSES = %w[received interpreted clarification confirmation completed failed rejected unsupported cancelled].freeze
    # "agent": structured steps proposed by an AI agent tool call (Ask Billie; Gateway#propose), validated like any plan.
    ROUTES = %w[system1_client system1_server system2 agent none].freeze
    # Who produced the plan: nil = the person, "agent" = an AI agent (its structured tool call or its free-text tool).
    ORIGINS = %w[agent].freeze

    belongs_to :user
    has_many :executions, class_name: "BillieCommand::CommandExecution", inverse_of: :command_request, dependent: :delete_all

    encrypts :normalized_input

    validates :request_id, :schema_version, :client, :status, presence: true
    validates :status, inclusion: {in: STATUSES}
    validates :route, inclusion: {in: ROUTES}, allow_nil: true
    validates :origin, inclusion: {in: ORIGINS}, allow_nil: true

    def agent_origin? = origin == "agent" || route == "agent"
  end
end
