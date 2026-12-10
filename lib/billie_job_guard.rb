# frozen_string_literal: true

require "json"
require "time"
require "openssl"

# Ownership guard for scheduled jobs on local Production (docs/campaigns/local-first-production/APP_CHANGES.md §4).
#
# Exactly one machine may run jobs, and a job must never change Production state after its environment loses write
# authority. The Mac agent passes the ownership epoch it holds in BILLIE_JOB_EPOCH, and the job proves it still holds it:
#
#   local  BILLIE_JOB_LEASE_FILE=<path>  signed JSON written by the Mac agent (ops/local-production/agent/billie_agent/jobs.py;
#          atomic rename, mode 0644 or stricter, owned by the cluster account so the service account cannot change it):
#            {"v":1,"epoch":7,"writer":"local","writable":true,"issued_ms":...,"valid_until_ms":...,"sig":"hmac-sha256:<hex>"}
#          sig = HMAC-SHA256(key, "BILLIE-JOB-LEASE-V1\n<epoch>\n<writer>\n<true|false>\n<valid_until_ms>\n<issued_ms>"), key from
#          BILLIE_JOB_LEASE_KEY or the file BILLIE_JOB_LEASE_KEY_FILE; without a key only the "sha256:" integrity field is
#          accepted. The job runs only if the signature verifies, epoch == BILLIE_JOB_EPOCH (>= when
#          BILLIE_JOB_EPOCH_MODE=min, for long-running services), writer is "local", writable is true, the lease is not
#          expired, was not issued in the future (clock skew, BILLIE_JOB_LEASE_SKEW_S=5), is not older than
#          BILLIE_JOB_LEASE_MAX_AGE_S (60) and does not claim more than BILLIE_JOB_LEASE_MAX_VALID_S (900).
#   cloud  BILLIE_JOB_FENCE=1  billie_release.write_fence must say epoch == BILLIE_JOB_EPOCH and writer == 'cloud'
#          (the same row the request fence uses). Every transaction of the job re-reads the row FOR SHARE right after
#          BEGIN (Adapter), so the Mac's epoch bump waits for it and every later transaction aborts. A refused Cloud job
#          exits 0 without side effects (rake billie:job:guard).
#
# Either way the database must accept writes (not in recovery, transaction_read_only off). The guard is required
# when BILLIE_DB_PROVIDER=local-production, BILLIE_STANDBY_ROLE=standby (a Cloud Run job may then write only under
# a fence epoch it was given) or when any of the variables above is set; it fails closed.
#
# enforce!(env) (rake billie:job:guard), with_enforcement (ApplicationJob, Puma threads) switch on the re-checks: the lease
# is re-read right before every COMMIT (Adapter#commit_db_transaction rolls back and raises Refused) and before every
# external side effect (guard_side_effect!: e-mail, AI provider calls, forecast service).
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
    # File.read with a length returns nil for an empty file; "" makes that a parse error (Refused), not a TypeError.
    JSON.parse(File.read(path, 4096).to_s)
  rescue SystemCallError
    raise Refused, "the lease file cannot be read"
  rescue JSON::ParserError
    raise Refused, "the lease file is not valid JSON"
  end

  def number(value)
    value.is_a?(Integer) ? value : nil
  end

  def float_env(env, name, default)
    text = env[name].to_s.strip
    text.empty? ? default : Float(text)
  rescue ArgumentError
    default
  end

  def lease_key(env)
    key = env["BILLIE_JOB_LEASE_KEY"].to_s.strip
    if key.empty? && !env["BILLIE_JOB_LEASE_KEY_FILE"].to_s.strip.empty?
      begin
        key = File.read(env["BILLIE_JOB_LEASE_KEY_FILE"], 4096).strip
      rescue SystemCallError
        raise Refused, "the job lease key file cannot be read"
      end
    end
    key.empty? ? nil : key
  end

  def lease_payload(epoch, writer, writable, valid_until_ms, issued_ms)
    "BILLIE-JOB-LEASE-V1\n#{epoch}\n#{writer}\n#{writable ? "true" : "false"}\n#{valid_until_ms}\n#{issued_ms}"
  end

  def expected_signature(payload, key)
    key ? "hmac-sha256:" + OpenSSL::HMAC.hexdigest("SHA256", key, payload) : "sha256:" + OpenSSL::Digest::SHA256.hexdigest(payload)
  end

  def secure_equal?(a, b)
    a.bytesize == b.bytesize && OpenSSL.fixed_length_secure_compare(a, b)
  end

  # Raises Refused unless the lease file says this machine owns writes under `epoch` (nil: any epoch).
  def verify_lease!(path, epoch: nil, now: Time.now, env: ENV)
    lease = read_lease(path)
    raise Refused, "the lease file is malformed" unless lease.is_a?(Hash)
    lease_epoch, valid_ms, issued_ms = number(lease["epoch"]), number(lease["valid_until_ms"]), number(lease["issued_ms"])
    writer, sig, writable = lease["writer"], lease["sig"], lease["writable"]
    if [lease_epoch, valid_ms, issued_ms].include?(nil) || !writer.is_a?(String) || !sig.is_a?(String) || ![true, false].include?(writable)
      raise Refused, "the lease file is malformed"
    end
    expected = expected_signature(lease_payload(lease_epoch, writer, writable, valid_ms, issued_ms), lease_key(env))
    raise Refused, "the lease file signature is invalid" unless secure_equal?(sig, expected)
    if epoch
      if env["BILLIE_JOB_EPOCH_MODE"].to_s.strip.downcase == "min"
        raise Refused, "the lease epoch is #{lease_epoch}, older than #{epoch}" if lease_epoch < epoch
      elsif lease_epoch != epoch
        raise Refused, "the lease epoch is #{lease_epoch}, not #{epoch}"
      end
    end
    raise Refused, "the lease writer is not local" unless writer == "local"
    raise Refused, "the write gate is closed" unless writable
    now_ms = now.to_f * 1000
    raise Refused, "the lease was issued in the future (clock skew)" if issued_ms > now_ms + float_env(env, "BILLIE_JOB_LEASE_SKEW_S", 5.0) * 1000
    raise Refused, "the lease file is stale (the agent has stopped refreshing it)" if now_ms - issued_ms > float_env(env, "BILLIE_JOB_LEASE_MAX_AGE_S", 60.0) * 1000
    raise Refused, "the lease claims an implausibly long validity" if valid_ms - issued_ms > float_env(env, "BILLIE_JOB_LEASE_MAX_VALID_S", 900.0) * 1000
    raise Refused, "the lease has expired" if valid_ms <= now_ms
    lease
  end

  def verify_fence!(connection, epoch)
    row = connection.select_one("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR SHARE")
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
    verify_lease!(lease_path, epoch: epoch, now: now, env: env) unless lease_path.empty?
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
    verify_lease!(path, epoch: job_epoch(env), now: now, env: env) unless path.empty?
    true
  end

  # Long-running in-process threads (config/puma.rb): true when nothing demands a lease, or the lease says go.
  def lease_permits?(env = ENV, now: Time.now)
    path = env["BILLIE_JOB_LEASE_FILE"].to_s.strip
    return env["BILLIE_DB_PROVIDER"] != "local-production" if path.empty?
    epoch = env["BILLIE_JOB_EPOCH"].to_s.strip.match?(/\A\d{1,18}\z/) ? env["BILLIE_JOB_EPOCH"].to_i : nil
    verify_lease!(path, epoch: epoch, now: now, env: env.to_h.merge("BILLIE_JOB_EPOCH_MODE" => "min"))
    true
  rescue Refused
    false
  end

  # ---- enforcement: lease re-checked before every commit and external side effect ------------------------------------

  THREAD_KEY = :billie_job_guard_env
  @process_env = nil

  # Jobs and long-running services that run under a lease (not a Cloud web service, which is fenced per request).
  def lease_context?(env = ENV)
    env["BILLIE_DB_PROVIDER"] == "local-production" || VARIABLES.any? { |name| !env[name].to_s.strip.empty? }
  end

  def fence_mode?(env)
    %w[1 true yes on].include?(env["BILLIE_JOB_FENCE"].to_s.strip.downcase)
  end

  # Exit status of a refused job process: Cloud (fence mode) refusals are a normal "nothing to do" (0), local ones fail.
  def refused_exit_status(env = ENV) = fence_mode?(env) ? 0 : 1

  def enforce!(env = ENV)
    @process_env = env.to_h.dup.freeze
    sync_leased_connections!
  end

  def stop_enforcing!
    @process_env = nil
    Thread.current.thread_variable_set(THREAD_KEY, nil)
    sync_leased_connections!
  end

  # ---- fail closed for statements outside a guarded transaction -----------------------------------------------------
  #
  # In a job process (enforce!, i.e. rake billie:job:guard) every connection gets default_transaction_read_only = on, so a
  # write issued in autocommit (delete_all / update_all / insert_all / update_columns outside `transaction`) fails with a
  # read-only error instead of running unchecked. A transaction that passed the guard (Adapter#begin_db_transaction: fence row
  # re-read FOR SHARE in Cloud fence mode, lease re-read before COMMIT in lease mode) starts with SET TRANSACTION READ WRITE.
  # Job code must therefore do its writes inside `transaction`. Web threads and in-process background threads are not
  # touched: they are not process-enforced.
  def session_guard? = !@process_env.nil?

  # Brings the session setting of one connection in line with the process state. Not inside a transaction (the SET would
  # be rolled back with it); a connection is synced when checked out, when (re)configured and when enforcement changes.
  def sync_session!(connection)
    want = session_guard?
    return if (connection.instance_variable_get(:@billie_job_session_ro) || false) == want
    return if connection.transaction_open?
    connection.execute("SET SESSION default_transaction_read_only = #{want ? "on" : "off"}")
    connection.instance_variable_set(:@billie_job_session_ro, want)
  end

  def sync_leased_connections!
    return unless defined?(ActiveRecord::Base)
    ActiveRecord::Base.connection_handler.each_connection_pool do |pool|
      next unless pool.active_connection?
      connection = pool.lease_connection
      sync_session!(connection) if connection.respond_to?(:billie_job_sync_session)
    end
  end

  def enforcing_env = Thread.current.thread_variable_get(THREAD_KEY) || @process_env
  def enforcing? = !enforcing_env.nil?

  # For a dedicated background thread: enforce for the rest of its life.
  def enforce_thread!(env = ENV)
    Thread.current.thread_variable_set(THREAD_KEY, env.to_h.dup.freeze)
  end

  # Runs the block with the lease enforced in this thread (ApplicationJob, Puma threads).
  def with_enforcement(env = ENV)
    previous = Thread.current.thread_variable_get(THREAD_KEY)
    Thread.current.thread_variable_set(THREAD_KEY, env.to_h.dup.freeze)
    yield
  ensure
    Thread.current.thread_variable_set(THREAD_KEY, previous)
  end

  # ApplicationJob: false (do not run) when the lease does not hold; otherwise yields with enforcement on.
  def guarded_perform(env = ENV, now: Time.now)
    return yield unless lease_context?(env) || enforcing?
    scope = enforcing_env || env
    begin
      still_owner!(scope, now: now) unless fence_mode?(scope)
    rescue Refused => error
      Rails.logger.warn("Job not performed: #{error.message}") if defined?(Rails) && Rails.logger
      return false
    end
    with_enforcement(scope) { yield }
  end

  # Right before an external side effect (e-mail, provider call). No-op when nothing is enforced.
  def guard_side_effect!(kind, now: Time.now)
    env = enforcing_env
    return true unless env
    still_owner!(env, now: now)
    true
  rescue Refused => error
    raise Refused, "#{kind} refused: #{error.message}"
  end

  # Called by Adapter. Lease mode: the lease is re-read when a transaction starts (and again before its COMMIT).
  def before_begin!(now: Time.now)
    env = enforcing_env
    return unless env && !fence_mode?(env)
    still_owner!(env, now: now)
  end

  # Called by Adapter. Fence mode: the transaction holds FOR SHARE on the fence row from its start.
  def after_begin!(connection)
    env = enforcing_env
    return unless env && fence_mode?(env)
    verify_fence!(connection, job_epoch(env))
  end

  def before_commit!(connection, now: Time.now)
    env = enforcing_env
    return unless env
    still_owner!(env, now: now)
  end

  # Prepended to the PostgreSQL adapter by config/initializers/zz_billie_job_guard.rb. Costs nothing unless enforced.
  module Adapter
    # Checkout and (re)configuration: a process-enforced job gets read-only sessions, everything else read-write.
    def billie_job_sync_session
      BillieJobGuard.sync_session!(self)
    end

    def begin_db_transaction
      super
      return unless BillieJobGuard.enforcing?
      begin
        # Lease mode: the lease must hold before this transaction may become writable. SET TRANSACTION READ WRITE below
        # overrides the Mac agent's database fence (default_transaction_read_only = on) for this one transaction, so
        # without this check a job whose lease is gone could write (not commit) behind a closed fence.
        BillieJobGuard.before_begin!
        # First statement of the transaction; the fence check follows, so nothing can be written before it passed.
        internal_execute("SET TRANSACTION READ WRITE", "TRANSACTION", allow_retry: false, materialize_transactions: false) if BillieJobGuard.session_guard?
        BillieJobGuard.after_begin!(self)
      rescue Exception # rubocop:disable Lint/RescueException
        abandon_job_transaction
        raise
      end
    end

    def commit_db_transaction
      if BillieJobGuard.enforcing?
        begin
          BillieJobGuard.before_commit!(self)
        rescue Exception # rubocop:disable Lint/RescueException
          abandon_job_transaction
          raise
        end
      end
      super
    end

    private

    def configure_connection
      super
      @billie_job_session_ro = nil
      BillieJobGuard.sync_session!(self)
    end

    def abandon_job_transaction
      internal_execute("ROLLBACK", "TRANSACTION", allow_retry: false, materialize_transactions: false)
    rescue
      nil
    end
  end
end
