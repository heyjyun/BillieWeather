module BillieCredits
  # Periodic credit-ledger upkeep (BillieCredits::Maintenance): hold reaper, grant expiry, reconciliation.
  # Not scheduled anywhere while Billie Credits is off in Production (docs/operations/SCHEDULED_JOBS.md).
  class MaintenanceJob < ApplicationJob
    queue_as :default

    class Partial < StandardError; end

    # A partial run raises so the job backend retries it (the work is idempotent).
    retry_on StandardError, wait: 10.minutes, attempts: 3

    # Production runs the :inline adapter, which cannot schedule a delayed retry (enqueue_at raises
    # NotImplementedError and would hide the real failure). There the original error surfaces instead;
    # a real queue retries as declared above. Same pattern as BillieCommand::RetentionJob.
    def retry_job(options = {})
      if queue_adapter.is_a?(ActiveJob::QueueAdapters::InlineAdapter) && options[:error]
        raise options[:error]
      end
      super
    end

    def perform
      result = Maintenance.call
      # Counts and public ids only; a reconciliation mismatch must be visible to whoever runs the schedule.
      raise Partial, "billie_credits maintenance partial: #{JSON.generate(result.except(:reconciliation).merge(reconciliation: result[:reconciliation].slice(:wallets, :ok, :failure_count)))}" if result[:status] == "partial"
      result
    end
  end
end
