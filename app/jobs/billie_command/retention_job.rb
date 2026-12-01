module BillieCommand
  # Daily command-record retention (BillieCommand::Observability::Retention).
  class RetentionJob < ApplicationJob
    queue_as :default

    # A partial run raises so the job backend retries it (the work is idempotent).
    retry_on StandardError, wait: 10.minutes, attempts: 3

    def perform
      result = Observability::Retention.call
      raise "billie_command retention #{result[:status]}" if result[:status] == "partial"
      result
    end
  end
end
