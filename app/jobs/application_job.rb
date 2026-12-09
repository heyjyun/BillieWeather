class ApplicationJob < ActiveJob::Base
  # Automatically retry jobs that encountered a deadlock
  # retry_on ActiveRecord::Deadlocked

  # Most jobs are safe to ignore if the underlying records are no longer available
  # discard_on ActiveJob::DeserializationError

  # A process held read-only (BILLIE_STANDBY_MODE=readonly, lib/billie_standby.rb) performs no job.
  before_perform { throw :abort if BillieStandby.env_readonly? }
end
