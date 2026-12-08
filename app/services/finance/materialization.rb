require "digest"

module Finance
  # The financial materialization engine (docs/campaigns/task-01/ARCHITECTURE.md).
  #
  # Derived, persisted monthly facts over an owner's ledger, kept current from a change log that database
  # triggers write (BillieFinanceSignal). The ledger tables stay the only authority: every fact can be deleted
  # and is rebuilt from them, and every reader has the live computation as its fallback.
  #
  # Freshness contract. A reader's statement returns the facts together with a `fresh` flag evaluated in
  # the same snapshot: the owner's facts were built by this engine version in the current epoch and no
  # recorded change is waiting. Facts that are not fresh are never served: the reader first lets the
  # refresher apply the waiting changes and reads again, and computes live when that is not possible
  # (another refresher is working, the signal is not installed, the engine is off).
  #
  # Modes (BILLIE_FINANCE_MATERIALIZATION, default "off"):
  #   off     readers compute live, exactly as before the engine existed
  #   shadow  readers return the live result and also compute the materialized one; a difference is
  #           recorded in finance_materialization_events and logged
  #   on      readers return the materialized result when it is fresh, the live one otherwise
  module Materialization
    MODES = %w[off shadow on].freeze
    SIGNAL_CHECK_SECONDS = 30
    # The engine's own tables: derived data and bookkeeping, never authoritative.
    TABLES = %w[
      finance_change_log finance_materialization_epochs finance_materialization_states
      finance_account_period_facts finance_flow_period_facts finance_materialization_events
      finance_flow_valued_facts finance_flow_valued_periods
    ].freeze
    Busy = Class.new(StandardError)
    ShadowMismatch = Class.new(StandardError)

    class << self
      def mode
        Thread.current[:finance_materialization_mode] || configured_mode
      end

      def configured_mode
        value = ENV["BILLIE_FINANCE_MATERIALIZATION"].to_s
        MODES.include?(value) ? value : "off"
      end

      # Runs the block in `mode` on this thread (tests, benchmarks, the verifier).
      def with_mode(mode)
        raise ArgumentError, "unknown mode #{mode.inspect}" unless MODES.include?(mode.to_s)
        previous = Thread.current[:finance_materialization_mode]
        Thread.current[:finance_materialization_mode] = mode.to_s
        yield
      ensure
        Thread.current[:finance_materialization_mode] = previous
      end

      def connection = ActiveRecord::Base.connection

      # Whether this database has the triggers of this version. Checked in the catalog at most every
      # SIGNAL_CHECK_SECONDS per process; without them nothing here is trusted.
      def signal?
        now = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        checked = @signal_checked
        return checked[1] if checked && now - checked[0] < SIGNAL_CHECK_SECONDS && !Rails.env.test?
        value = uncached { BillieFinanceSignal.installed?(connection) }
        @signal_checked = [now, value]
        value
      rescue ActiveRecord::StatementInvalid
        false
      end

      def reset_signal_check! = @signal_checked = nil

      # Identifies how facts are computed: the aggregate statements and the currency units they embed. A change
      # of either makes every stored state stale, so the next read rebuilds.
      def engine_version
        @engine_version ||= "mz1-" + Digest::SHA256.hexdigest([Facts.account_select("src"), Facts.flow_select("src")].join("\n"))[0, 24]
      end

      # The engine's own control reads must see the database, not the request's query cache.
      def uncached(&block) = ActiveRecord::Base.uncached(&block)

      def current_epoch = uncached { connection.select_value("SELECT COALESCE(MAX(id), 0) FROM finance_materialization_epochs").to_i }

      # SQL boolean: the owner's facts are current in the statement's own snapshot.
      def fresh_sql(user_id)
        id = Integer(user_id)
        <<~SQL.squish
          (EXISTS (SELECT 1 FROM finance_materialization_states st
                   WHERE st.user_id = #{id} AND st.engine_version = #{connection.quote(engine_version)}
                     AND st.verified_status IS DISTINCT FROM 'quarantined'
                     AND st.epoch = (SELECT COALESCE(MAX(id), 0) FROM finance_materialization_epochs))
           AND NOT EXISTS (SELECT 1 FROM finance_change_log l WHERE l.user_id = #{id} AND l.effect <> 'touch'))
        SQL
      end

      def fresh?(user_id) = uncached { connection.select_value("SELECT #{fresh_sql(user_id)}") == true }

      # Applies the owner's waiting changes (or builds their facts). :refreshed, :built, :current or :busy.
      def refresh(user_id, force: false) = Refresher.new(user_id).call(force: force)

      # Serves one read.
      #   live          -> the authoritative computation
      #   materialized  -> [fresh, value] from one statement (see the freshness contract above)
      #   same          -> (live value, materialized value) -> true when they agree; default ==
      def serve(user_id, reader:, live:, materialized:, same: nil)
        current = mode
        return live.call if current == "off" || !signal?
        if current == "shadow"
          value = live.call
          shadow(user_id, reader, value, materialized, same)
          return value
        end
        fresh, value = read_fresh(user_id, materialized)
        fresh ? value : live.call
      rescue ActiveRecord::StatementInvalid, Busy => error
        raise if Rails.env.test? && !error.is_a?(Busy)
        record("error", user_id: user_id, reader: reader, details: {error: error.class.name})
        live.call
      end

      # [fresh, value]: reads, and when the facts are behind lets the refresher catch up once and reads again.
      def read_fresh(user_id, materialized)
        fresh, value = isolated(&materialized)
        return [fresh, value] if fresh
        return [false, nil] if refresh(user_id) == :busy
        isolated(&materialized)
      end

      # Inside a caller's transaction a failed statement would abort it; a savepoint keeps the fallback usable.
      # The transaction a test wraps around itself is not a caller's (it is not joinable), and a failed
      # statement is raised there anyway, so tests send the statements Production sends.
      def isolated(&block)
        transaction = connection.current_transaction
        (transaction.open? && transaction.joinable?) ? connection.transaction(requires_new: true) { block.call } : block.call
      end

      # Monotonic per owner and domain while the epoch lasts: "<epoch>.<revision>". Waiting changes are applied
      # first, so the value read BEFORE computing something from the ledger is a safe cache key for it: a later
      # change always produces a different value. nil when the signal is missing or a refresher is busy; the
      # caller must then not cache.
      def revision(user_id, domain: nil)
        return unless signal?
        return if refresh(user_id) == :busy
        state = uncached { State.find_by(user_id: user_id) }
        return unless state
        "#{state.epoch}.#{domain ? state.revisions.fetch(domain.to_s, 0) : state.revision}"
      end

      # Checks stored facts against the ledger and repairs them (Verifier).
      def verify(user_id, repair: true) = Verifier.new(user_id).call(repair: repair)

      # Ends a quarantine after its cause was fixed: the owner's facts are rebuilt and checked again.
      def release(user_id)
        State.where(user_id: user_id, verified_status: "quarantined").update_all(verified_status: nil)
        refresh(user_id, force: true)
        verify(user_id)
      end

      # Owners with waiting changes, oldest first: what a sweep refreshes.
      def pending_user_ids(limit: 500)
        uncached { connection.select_values("SELECT user_id FROM finance_change_log GROUP BY user_id ORDER BY MIN(id) LIMIT #{Integer(limit)}") }
      end

      # Log rows of owners that no longer exist (the log has no foreign key).
      def prune_orphans
        connection.exec_delete("DELETE FROM finance_change_log l WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id)")
      end

      def record(kind, user_id: nil, reader: nil, details: {})
        Event.create!(user_id: user_id, kind: kind, reader: reader, details: details)
      rescue ActiveRecord::ActiveRecordError => error
        Rails.logger.warn("finance materialization event #{kind} not recorded: #{error.class}")
        nil
      end

      # Removes everything derived for an owner (Finance::DataDeletion). The change log has no foreign key,
      # so it is cleared here; a later write starts a fresh build.
      def forget(user_id)
        id = Integer(user_id)
        [AccountFact, FlowFact, State, Event].each { |model| model.where(user_id: id).delete_all }
        Valued.forget(id)
        connection.execute("DELETE FROM finance_change_log WHERE user_id = #{id}")
        nil
      end

      private

      def shadow(user_id, reader, live_value, materialized, same)
        fresh, value = read_fresh(user_id, materialized)
        return record("shadow_skipped", user_id: user_id, reader: reader) unless fresh
        agree = same ? same.call(live_value, value) : live_value == value
        return if agree
        Rails.logger.warn("finance materialization shadow mismatch: reader=#{reader} user=#{user_id}")
        record("shadow_mismatch", user_id: user_id, reader: reader, details: {engine_version: engine_version})
        # Whole-suite shadow runs (TEST-RESULTS.md): a difference fails the test that produced it.
        raise ShadowMismatch, "#{reader}: materialized result differs from the live one" if ENV["BILLIE_FINANCE_MATERIALIZATION_STRICT"] == "1"
      rescue ActiveRecord::StatementInvalid, Busy => error
        raise if Rails.env.test? && !error.is_a?(Busy)
        record("error", user_id: user_id, reader: reader, details: {error: error.class.name, shadow: true})
      end
    end
  end
end
