# frozen_string_literal: true

require "json"
require "time"

# Ownership guard for scheduled jobs on local Production (docs/campaigns/local-first-production/APP_CHANGES.md §4).
#
# Exactly one machine may run jobs. The Mac agent passes the ownership epoch it holds in BILLIE_JOB_EPOCH, and the job
# proves it still holds it:
#
#   local  BILLIE_JOB_LEASE_FILE=<path>  JSON written by the Mac agent (atomic rename, mode 0644 or stricter):
#            {"epoch": 7, "writer": "local", "writable": true, "lease_expires_at": 1765300000}
#          lease_expires_at is Unix seconds or an ISO 8601 time. The job runs only if epoch == BILLIE_JOB_EPOCH,
#          writer is "local", writable is true and the lease has not expired.
#   cloud  BILLIE_JOB_FENCE=1  billie_release.write_fence must say epoch == BILLIE_JOB_EPOCH and writer == 'cloud'
#          (the same row the request fence uses).
#
# Either way the database must accept writes (not in recovery, transaction_read_only off). The guard is required
# when BILLIE_DB_PROVIDER=local-production, BILLIE_STANDBY_ROLE=standby (a Cloud Run job may then write only under
# a fence epoch it was given) or when any of the variables above is set; it fails closed. Cloud Run Jobs
# do not use it until the scheduler workstream passes an epoch (see the document).
module BillieJobGuard
  class Refused < StandardError; end

  VARIABLES = %w[BILLIE_JOB_EPOCH BILLIE_JOB_LEASE_FILE BILLIE_JOB_FENCE].freeze

  module_function

  def required?(env = ENV)
    env["BILLIE_DB_PROVIDER"] == "local-production" || env["BILLIE_STANDBY_ROLE"].to_s.strip.downcase == "standby" || VARIABLES.any? { |name| !env[name].to_s.strip.empty? }
  end

  def job_epoch(env)
    text = env["BILLIE_JOB_EPOCH"].to_s.strip
    raise Refused, "BILLIE_JOB_EPOCH is missing or not a number" unless text.match?(/\A\d{1,18}\z/)
    text.to_i
  end

  def read_lease(path)
    stat = File.stat(path)
    raise Refused, "the lease file is not a regular file" unless stat.file?
    raise Refused, "the lease file must not be writable by others" if stat.mode & 0o002 != 0
    JSON.parse(File.read(path, 4096))
  rescue SystemCallError
    raise Refused, "the lease file cannot be read"
  rescue JSON::ParserError
    raise Refused, "the lease file is not valid JSON"
  end

  def expiry(value)
    case value
    when Numeric then Time.at(value)
    when String then Time.iso8601(value)
    end
  rescue ArgumentError
    nil
  end

  # Raises Refused unless the lease file says this machine owns writes under `epoch` (nil: any epoch).
  def verify_lease!(path, epoch: nil, now: Time.now)
    lease = read_lease(path)
    raise Refused, "the lease file is malformed" unless lease.is_a?(Hash)
    raise Refused, "the lease epoch is #{lease["epoch"].inspect}, not #{epoch}" if epoch && lease["epoch"] != epoch
    raise Refused, "the lease writer is not local" unless lease["writer"] == "local"
    raise Refused, "the write gate is closed" unless lease["writable"] == true
    expires = expiry(lease["lease_expires_at"])
    raise Refused, "the lease has expired" unless expires && expires > now
    lease
  end

  def verify_fence!(connection, epoch)
    row = connection.select_one("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1")
    raise Refused, "the write fence does not say cloud owns epoch #{epoch}" unless row && row["epoch"].to_i == epoch && row["writer"] == "cloud"
    true
  end

  def verify_writable!(connection)
    row = connection.select_one("SELECT pg_is_in_recovery() AS recovery, current_setting('transaction_read_only') AS read_only")
    raise Refused, "the database does not accept writes" if row["recovery"] == true || row["recovery"] == "t" || row["read_only"] != "off"
    true
  end

  # Whole check for a job process. Raises Refused.
  def check!(env = ENV, connection: nil, now: Time.now)
    epoch = job_epoch(env)
    lease_path = env["BILLIE_JOB_LEASE_FILE"].to_s.strip
    fence = %w[1 true yes on].include?(env["BILLIE_JOB_FENCE"].to_s.strip.downcase)
    raise Refused, "set BILLIE_JOB_LEASE_FILE (local) or BILLIE_JOB_FENCE=1 (cloud)" if lease_path.empty? && !fence
    raise Refused, "BILLIE_JOB_LEASE_FILE and BILLIE_JOB_FENCE are mutually exclusive" if !lease_path.empty? && fence
    verify_lease!(lease_path, epoch: epoch, now: now) unless lease_path.empty?
    if connection
      verify_fence!(connection, epoch) if fence
      verify_writable!(connection)
    elsif fence
      raise Refused, "the fence check needs a database connection"
    end
    epoch
  end

  # Before each commit of a long job: the lease must still hold (no database round trip).
  def still_owner!(env = ENV, now: Time.now)
    path = env["BILLIE_JOB_LEASE_FILE"].to_s.strip
    verify_lease!(path, epoch: job_epoch(env), now: now) unless path.empty?
    true
  end

  # Long-running in-process threads (config/puma.rb): true when nothing demands a lease, or the lease says go.
  def lease_permits?(env = ENV, now: Time.now)
    path = env["BILLIE_JOB_LEASE_FILE"].to_s.strip
    return env["BILLIE_DB_PROVIDER"] != "local-production" if path.empty?
    verify_lease!(path, now: now)
    true
  rescue Refused
    false
  end
end
