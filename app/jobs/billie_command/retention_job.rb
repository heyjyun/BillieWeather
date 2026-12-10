module BillieCommand
  # Daily command-record retention (BillieCommand::Observability::Retention).
  class RetentionJob < ApplicationJob
    queue_as :default

    # A partial run raises so the job backend retries it (the work is idempotent).
    retry_on StandardError, wait: 10.minutes, attempts: 3

    # Production runs the :inline adapter, which cannot schedule a delayed retry (enqueue_at raises
    # NotImplementedError and would hide the real failure). There the original error surfaces instead;
    # a real queue retries as declared above.
    def retry_job(options = {})
      if queue_adapter.is_a?(ActiveJob::QueueAdapters::InlineAdapter) && options[:error]
        raise options[:error]
      end
      super
    end

    def perform
      result = Observability::Retention.call
      raise "billie_command retention #{result[:status]}" if result[:status] == "partial"
      result
    end
  end
end
