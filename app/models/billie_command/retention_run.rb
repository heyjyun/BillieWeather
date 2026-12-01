module BillieCommand
  # Monitoring record of one command-retention run (Observability::Retention).
  class RetentionRun < ActiveRecord::Base
    self.table_name = "billie_command_retention_runs"
    STATUSES = %w[running succeeded partial failed skipped].freeze
    validates :status, inclusion: {in: STATUSES}
  end
end
