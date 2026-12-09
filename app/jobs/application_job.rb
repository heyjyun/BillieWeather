class ApplicationJob < ActiveJob::Base
  # Automatically retry jobs that encountered a deadlock
  # retry_on ActiveRecord::Deadlocked

  # Most jobs are safe to ignore if the underlying records are no longer available
  # discard_on ActiveJob::DeserializationError

  # A process held read-only (BILLIE_STANDBY_MODE=readonly, lib/billie_standby.rb) performs no job.
  before_perform { throw :abort if BillieStandby.env_readonly? }

  # Local Production (lib/billie_job_guard.rb): a job starts only while the Mac agent's lease file says this machine owns
  # writes, and while it runs every COMMIT and external side effect re-checks the lease. Inert everywhere else.
  around_perform do |_job, block|
    BillieJobGuard.guarded_perform { block.call }
  end
end
