# frozen_string_literal: true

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
module BillieWriteFence
  class Fenced < StandardError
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
      if BillieWriteFence.readonly?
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
      BillieWriteFence.check!(self) if BillieWriteFence.active? && open_transactions.zero? && write_query?(sql)
      super
    end
  end
end
