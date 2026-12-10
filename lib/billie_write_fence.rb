# frozen_string_literal: true

require "active_record"

# Neon write fence for Cloud Run writes during a failover (docs/campaigns/local-first-production/FAILOVER_PROTOCOL.md §8.5).
#
# Cloud Run may write only while the edge says `x-billie-standby: write` with the ownership epoch it holds
# (BillieStandby puts that epoch in BillieWriteFence.with_epoch). Every write transaction on that request then
# starts with
#
#   SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR SHARE
#
# and is rolled back unless the row says `epoch = <request epoch>` and `writer = 'cloud'`. A request epoch newer
# than the row first claims it (`UPDATE ... SET epoch = <req>, writer = 'cloud' WHERE epoch < <req>`). The Mac's
# reconciliation bumps the row past every cloud epoch (`writer = 'none'`); its UPDATE waits for in-flight
# transactions that hold the share lock, and every later cloud transaction sees the new epoch and aborts.
#
# The table lives only in the Neon standby (ops/local-production/sync/fence.sql). Nothing is checked, and no query
# is made, unless an epoch is set, so local Production and normal requests pay nothing.
# A write statement issued outside any transaction is checked just before it runs (a few milliseconds of race);
# everything inside a transaction is checked atomically at BEGIN.
#
# Default deny (WS08, docs/architecture/FAILOVER_WRITE_INVARIANTS.md). The epoch lives in the execution context of the
# request, so code that leaves that context (a thread, an in-process async job, a boot hook, a console) used to write
# to Neon with no check at all. In a standby process (`BILLIE_STANDBY_ROLE=standby`, switched on by
# config/initializers/zz_billie_standby.rb) a context that holds no epoch is therefore read-only at the database:
# every transaction it opens is `READ ONLY` and a write statement outside a transaction is refused. The only ways to
# write from a standby process are an epoch (HTTP, cable, a job that carries its request's epoch: JobEpoch) and a
# Cloud job that passed the job guard in fence mode (BillieJobGuard, which checks the same row itself).
module BillieWriteFence
  # A refused write is a read-only refusal: code that already tolerates ActiveRecord::ReadOnlyError (a best-effort
  # write on a read path, the cache store) tolerates a fenced one the same way.
  class Fenced < ActiveRecord::ReadOnlyError
    def initialize(message = "write fence: this instance no longer owns Production writes")
      super
    end
  end

  KEY = :billie_write_fence_epoch
  READONLY_KEY = :billie_standby_readonly
  BUSY = :billie_write_fence_busy
  EPOCH_RANGE = (1..(2**62)).freeze

  SELECT_SQL = "SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR SHARE"
  CLAIM_SQL = "UPDATE billie_release.write_fence SET epoch = %<epoch>d, writer = 'cloud', updated_at = now() WHERE id = 1 AND epoch < %<epoch>d"

  module_function

  def parse_epoch(value)
    text = value.to_s.strip
    return nil unless text.match?(/\A\d{1,18}\z/)
    epoch = text.to_i
    EPOCH_RANGE.cover?(epoch) ? epoch : nil
  end

  # Read-only request (BillieStandby): every transaction it opens is `READ ONLY` at the database, so a GET that writes
  # fails instead of committing. Transaction-scoped on purpose: a session setting would leak through a pooler.
  def readonly? = ActiveSupport::IsolatedExecutionState[READONLY_KEY] == true

  def with_readonly
    previous = ActiveSupport::IsolatedExecutionState[READONLY_KEY]
    ActiveSupport::IsolatedExecutionState[READONLY_KEY] = true
    yield
  ensure
    ActiveSupport::IsolatedExecutionState[READONLY_KEY] = previous
  end

  def epoch = ActiveSupport::IsolatedExecutionState[KEY]
  def active? = !epoch.nil?

  # ---- default deny for a standby process ---------------------------------------------------------------------------
  @default_deny = false

  class << self
    attr_writer :default_deny
  end

  def default_deny? = @default_deny == true

  # BILLIE_STANDBY_UNFENCED_WRITES=maintenance switches default deny off for one owner-run maintenance process
  # (a repair on the standby database with nobody else writing). Never set it on a service.
  def default_deny_for?(env = ENV)
    env["BILLIE_STANDBY_ROLE"].to_s.strip.downcase == "standby" && env["BILLIE_STANDBY_UNFENCED_WRITES"].to_s.strip.downcase != "maintenance"
  end

  # True when this context may not write at all: a standby process, no epoch here, and not a guarded Cloud job.
  def denied?
    default_deny? && !active? && !guarded_job?
  end

  def guarded_job?
    defined?(BillieJobGuard) && BillieJobGuard.enforcing? && BillieJobGuard.fence_mode?(BillieJobGuard.enforcing_env)
  end

  def deny!(sql = nil)
    raise ActiveRecord::ReadOnlyError, "standby process: no write grant in this context#{sql ? " (#{sql.to_s[0, 40]})" : ""}"
  end

  def with_epoch(value)
    previous = ActiveSupport::IsolatedExecutionState[KEY]
    ActiveSupport::IsolatedExecutionState[KEY] = Integer(value)
    yield
  ensure
    ActiveSupport::IsolatedExecutionState[KEY] = previous
  end

  # Runs inside the connection's transaction (or just before an unwrapped write). Raises Fenced.
  def check!(connection)
    return if ActiveSupport::IsolatedExecutionState[BUSY]
    wanted = epoch
    return if wanted.nil?
    ActiveSupport::IsolatedExecutionState[BUSY] = true
    row = lock_row(connection)
    if row && wanted > row["epoch"].to_i
      connection.internal_exec_query(format(CLAIM_SQL, epoch: wanted), "Billie fence claim", [], allow_retry: false, materialize_transactions: false)
      row = lock_row(connection)
    end
    raise Fenced unless row && row["epoch"].to_i == wanted && row["writer"] == "cloud"
  ensure
    ActiveSupport::IsolatedExecutionState[BUSY] = false if wanted
  end

  def lock_row(connection)
    connection.internal_exec_query(SELECT_SQL, "Billie fence", [], allow_retry: false, materialize_transactions: false).to_a.first
  end

  # Prepended to the PostgreSQL adapter by config/initializers/zz_billie_standby.rb.
  module Adapter
    def begin_db_transaction
      super
      if BillieWriteFence.readonly? || BillieWriteFence.denied?
        internal_execute("SET TRANSACTION READ ONLY", "TRANSACTION", allow_retry: false, materialize_transactions: false)
      end
      return unless BillieWriteFence.active?
      begin
        BillieWriteFence.check!(self)
      rescue Exception # rubocop:disable Lint/RescueException
        # The BEGIN already ran: leave no open transaction behind whatever failed (fenced, table missing, outage).
        begin
          internal_execute("ROLLBACK", "TRANSACTION", allow_retry: false, materialize_transactions: false)
        rescue
          nil
        end
        raise
      end
    end

    private

    def preprocess_query(sql)
      if open_transactions.zero? && (BillieWriteFence.active? || BillieWriteFence.default_deny?) && write_query?(sql)
        # Outside a transaction a guarded Cloud job is exempt only when the whole session is read-only by default
        # (BillieJobGuard.enforce!): a thread-level enforcement does not make PostgreSQL refuse an autocommit write,
        # so that statement is denied here (review of the WS08 default-deny change).
        exempt_job = BillieWriteFence.guarded_job? && defined?(BillieJobGuard) && BillieJobGuard.session_guard?
        BillieWriteFence.active? ? BillieWriteFence.check!(self) : (BillieWriteFence.deny!(sql) if BillieWriteFence.denied? || (BillieWriteFence.default_deny? && !exempt_job))
      end
      super
    end
  end

  # Active Job: a job enqueued by a fenced request keeps that request's epoch wherever it is performed (inline, or on
  # the in-process async pool after the response: FinanceKnowledgeJob, AccountSecurityDeliveryJob). Its transactions
  # are then fenced like the request's own, also after the request has ended; a job that outlives the ownership
  # change is refused. Without an epoch nothing is added and nothing changes.
  module JobEpoch
    FIELD = "billie_fence_epoch"

    def self.included(base)
      base.around_perform do |job, block|
        epoch = job.billie_fence_epoch
        epoch ? BillieWriteFence.with_epoch(epoch) { block.call } : block.call
      end
    end

    attr_accessor :billie_fence_epoch

    def serialize
      epoch = billie_fence_epoch || BillieWriteFence.epoch
      epoch ? super.merge(FIELD => epoch) : super
    end

    def deserialize(job_data)
      super
      self.billie_fence_epoch = BillieWriteFence.parse_epoch(job_data[FIELD])
    end
  end
end
