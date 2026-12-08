module Finance
  module Materialization
    # Checks one owner's stored facts against the ledger and repairs them when they differ.
    #
    # The check is one statement: stored facts EXCEPT recomputed facts, both ways, together with the freshness
    # flag of the same snapshot. A difference only counts when the facts were fresh in that snapshot (otherwise a
    # change is simply still waiting). The recomputation uses the engine's own definition (Facts), so this
    # detects facts that drifted from their inputs: a write the signal missed, a damaged row, a manual edit of a
    # derived table. It does not judge the definition itself; that is what the oracle and reference-reader
    # tests are for (test/consistency, test/services/finance/materialization).
    #
    # Repair touches derived rows only: the owner's facts are rebuilt from the ledger and checked again. If
    # they still differ the owner is quarantined (readers compute live) and nothing is retried automatically,
    # so a persistent fault cannot turn into a rebuild loop. Every step leaves a finance_materialization_events
    # row with bucket keys and counts, never amounts.
    class Verifier
      Result = Struct.new(:status, :differences, :buckets, keyword_init: true) do
        def ok? = status == "ok"
      end
      SAMPLE = 20

      def initialize(user_id)
        @user_id = Integer(user_id)
      end

      def connection = ActiveRecord::Base.connection

      # status: "ok", "repaired", "quarantined", "unbuilt" (nothing stored yet), "busy" (could not get a quiet
      # snapshot) or "unavailable" (no signal).
      def call(repair: true)
        result = facts(repair: repair)
        %w[ok repaired].include?(result.status) ? valued(result, repair: repair) : result
      end

      # The converted facts (Valued) of every reporting currency stored for the owner, against a fresh
      # computation. Differing months are deleted, which is always safe: they are computed again when read.
      def valued(result, repair:)
        months = Materialization.uncached { Valued::Period.where(user_id: @user_id).distinct.pluck(:target) }.flat_map do |target|
          status, differing = Valued.new(@user_id, target).verify(repair: repair)
          %w[repaired mismatch].include?(status) ? differing.map { |month| "valued:#{target}:#{month}" } : []
        end
        return result if months.empty?
        Materialization.record("mismatch", user_id: @user_id, reader: "valued", details: {differences: months.size, buckets: months.first(SAMPLE)})
        return mark(Result.new(status: "mismatch", differences: months.size, buckets: months.first(SAMPLE))) unless repair
        State.where(user_id: @user_id).update_all(["repair_count = repair_count + 1, repaired_at = ?", Time.current])
        Materialization.record("repair", user_id: @user_id, reader: "valued", details: {differences: months.size})
        Result.new(status: "repaired", differences: result.differences + months.size, buckets: (result.buckets + months).first(SAMPLE))
      end

      def facts(repair: true)
        return Result.new(status: "unavailable", differences: 0, buckets: []) unless Materialization.signal?
        return Result.new(status: "unbuilt", differences: 0, buckets: []) unless Materialization.uncached { State.exists?(user_id: @user_id) }
        first = settled_check
        return first unless first.status == "mismatch"
        Materialization.record("mismatch", user_id: @user_id, reader: "verifier", details: {differences: first.differences, buckets: first.buckets})
        return mark(first) unless repair
        return Result.new(status: "busy", differences: first.differences, buckets: first.buckets) if Materialization.refresh(@user_id, force: true) == :busy
        second = settled_check
        if second.status == "ok"
          State.where(user_id: @user_id).update_all(["repair_count = repair_count + 1, repaired_at = ?, verified_at = ?, verified_status = 'ok'", Time.current, Time.current])
          Materialization.record("repair", user_id: @user_id, reader: "verifier", details: {differences: first.differences})
          Result.new(status: "repaired", differences: first.differences, buckets: first.buckets)
        elsif second.status == "mismatch"
          State.where(user_id: @user_id).update_all(["verified_at = ?, verified_status = 'quarantined'", Time.current])
          Materialization.record("quarantine", user_id: @user_id, reader: "verifier", details: {differences: second.differences, buckets: second.buckets})
          Result.new(status: "quarantined", differences: second.differences, buckets: second.buckets)
        else
          second
        end
      end

      # The raw comparison: [fresh, number of differing fact rows, sample of "table:account:period" keys].
      def compare
        owner = "t.user_id = #{@user_id}"
        pairs = [
          ["account", "finance_account_period_facts", Facts::ACCOUNT_COLUMNS, Facts.account_select("finance_transactions", where: owner), "bank_account_id"],
          ["flow", "finance_flow_period_facts", Facts::FLOW_COLUMNS, Facts.flow_select("finance_transactions", where: owner), "account_key"]
        ]
        diffs = pairs.map do |label, table, columns, select, account|
          stored = "SELECT #{columns.join(", ")} FROM #{table} WHERE user_id = #{@user_id}"
          "SELECT '#{label}:' || #{account} || ':' || period AS bucket FROM ((#{stored} EXCEPT #{select}) UNION ALL (#{select} EXCEPT #{stored})) d_#{label}"
        end
        row = Materialization.uncached do
          connection.select_rows(<<~SQL.squish).first
            WITH diff AS (#{diffs.join(" UNION ALL ")})
            SELECT #{Materialization.fresh_sql(@user_id)}, (SELECT COUNT(*) FROM diff),
              (SELECT COALESCE(array_agg(bucket), '{}') FROM (SELECT DISTINCT bucket FROM diff ORDER BY bucket LIMIT #{SAMPLE}) sample)
          SQL
        end
        buckets = row[2].is_a?(String) ? row[2].delete("{}").split(",") : Array(row[2])
        [row[0] == true, row[1].to_i, buckets]
      end

      private

      # Refreshes, then compares; a writer may commit in between, so a snapshot that is not fresh is tried again.
      def settled_check(attempts: 3)
        attempts.times do
          return Result.new(status: "busy", differences: 0, buckets: []) if Materialization.refresh(@user_id) == :busy
          fresh, differences, buckets = compare
          next unless fresh
          return Result.new(status: "mismatch", differences: differences, buckets: buckets) if differences.positive?
          State.where(user_id: @user_id).where("verified_status IS DISTINCT FROM 'quarantined'").update_all(["verified_at = ?, verified_status = 'ok'", Time.current])
          return Result.new(status: "ok", differences: 0, buckets: [])
        end
        Result.new(status: "busy", differences: 0, buckets: [])
      end

      def mark(result)
        State.where(user_id: @user_id).update_all(["verified_at = ?, verified_status = 'mismatch'", Time.current])
        result
      end
    end
  end
end
