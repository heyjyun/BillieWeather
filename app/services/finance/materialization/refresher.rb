module Finance
  module Materialization
    # Brings one owner's facts up to date with the change log, or builds them.
    #
    # Correctness (ARCHITECTURE.md §5). Every change of a fact's inputs commits together with a change-log
    # row naming the bucket (the triggers guarantee it). The refresher holds a per-owner transaction-level
    # advisory lock, first DELETEs the log rows it can see, then recomputes those buckets from the ledger in
    # later statements of the same READ COMMITTED transaction. Each later statement sees at least what the
    # DELETE saw, so a consumed change is always in the recomputed bucket; a change that commits afterwards
    # leaves its own log row behind and the bucket is recomputed again. Buckets are recomputed from the
    # authoritative rows, never adjusted by a delta, so applying a change twice, in any order, or after a
    # crash gives the same facts. Readers see the old facts with the waiting rows, or the new facts without
    # them, never a mixture (one transaction).
    #
    # Writers are never blocked: they only insert log rows, and the refresher reads the ledger without locks.
    # Two refreshers of one owner never interleave (the lock); the second returns :busy instead of waiting and
    # its reader computes live.
    class Refresher
      def initialize(user_id)
        @user_id = Integer(user_id)
      end

      def connection = ActiveRecord::Base.connection

      def call(force: false)
        State.transaction(requires_new: true) do
          next :busy unless lock
          entries = claim
          state = Materialization.uncached { State.find_by(user_id: @user_id) }
          epoch = Materialization.current_epoch
          if force || state.nil? || state.epoch != epoch || state.engine_version != Materialization.engine_version
            build(state, epoch, entries)
          elsif entries.empty?
            :current
          else
            apply(state, entries)
          end
        end
      end

      private

      def lock
        connection.execute("SELECT pg_try_advisory_xact_lock(hashtextextended('finance_mz:owner:#{@user_id}', 0))").getvalue(0, 0).then { |held| held == true || held == "t" }
      end

      # Consumes every log row of the owner visible now: [[domain, effect, account_key, period], ...].
      def claim
        connection.execute("DELETE FROM finance_change_log WHERE user_id = #{@user_id} RETURNING domain, effect, account_key, period").values
      end

      def build(state, epoch, entries)
        connection.execute("DELETE FROM finance_account_period_facts WHERE user_id = #{@user_id}")
        connection.execute("DELETE FROM finance_flow_period_facts WHERE user_id = #{@user_id}")
        Valued.forget(@user_id)
        owner = "t.user_id = #{@user_id}"
        insert("finance_account_period_facts", Facts::ACCOUNT_COLUMNS, Facts.account_select("finance_transactions", where: owner))
        insert("finance_flow_period_facts", Facts::FLOW_COLUMNS, Facts.flow_select("finance_transactions", where: owner))
        now = Time.current
        state ||= State.new(user_id: @user_id, built_at: now, refreshed_at: now)
        first = state.new_record?
        state.assign_attributes(epoch: epoch, engine_version: Materialization.engine_version, built_at: now, refreshed_at: now,
          build_count: state.build_count + 1)
        bump(state, entries)
        state.save!
        Materialization.record("build", user_id: @user_id, details: {first: first, epoch: epoch}) unless first
        :built
      end

      def apply(state, entries)
        return build(state, state.epoch, entries) if entries.any? { |_, effect, _, _| effect == "all" }
        keys = entries.filter_map { |_, effect, account, period| [account.to_i, period.to_date] if effect == "keys" }.uniq
        return build(state, state.epoch, entries) if keys.size > Facts::MAX_KEYS
        recompute(keys) if keys.any?
        bump(state, entries)
        state.assign_attributes(refreshed_at: Time.current, refresh_count: state.refresh_count + 1)
        state.save!
        :refreshed
      end

      # Replaces the facts of the given buckets with what the ledger says now.
      def recompute(keys)
        with = Facts.keyed_source(@user_id, keys)
        # Converted facts are kept per month: a dirty bucket ends its month's, and the next reader computes it again.
        Valued.forget(@user_id, periods: keys.map(&:last).uniq)
        connection.execute("#{with} DELETE FROM finance_account_period_facts f USING k WHERE f.user_id = #{@user_id} AND f.bank_account_id = k.account_key AND f.period = k.period")
        connection.execute("#{with} DELETE FROM finance_flow_period_facts f USING k WHERE f.user_id = #{@user_id} AND f.account_key = k.account_key AND f.period = k.period")
        insert("finance_account_period_facts", Facts::ACCOUNT_COLUMNS, Facts.account_select("src"), with: with)
        insert("finance_flow_period_facts", Facts::FLOW_COLUMNS, Facts.flow_select("src"), with: with)
      end

      def insert(table, columns, select, with: nil)
        connection.execute("#{with} INSERT INTO #{table} (#{columns.join(", ")}) #{select}")
      end

      def bump(state, entries)
        return if entries.empty?
        counts = entries.group_by(&:first).transform_values(&:size)
        state.revision += entries.size
        state.revisions = state.revisions.merge(counts) { |_, old, added| old.to_i + added }
      end
    end
  end
end
