require "digest"

module Finance
  module Materialization
    # Converted flow facts: for one owner and one reporting currency, the monthly sums of the entries that
    # Fx::LedgerValues converts row by row (another denomination, none, or an amount finer than the minor unit).
    #
    # The values are computed by Fx::LedgerValues itself, bucket by bucket, so a stored sum is the sum that
    # class would produce for the same entries. A conversion depends on the entry (covered by the change
    # signal: the refresher deletes a month's converted facts when one of its buckets is dirty), on the code
    # (VERSION is a digest of the files that define a conversion) and on the rate sheet in force on the entry's
    # date. LedgerValues ignores a sheet more than 7 days older than the entry, so the sheets a month can use
    # are those effective from 7 days before its first day to its last day. Their ids (content digests) and
    # synchronization times, with VERSION, are the month's stamp. A reader recomputes the stamp from the sheet
    # table in the statement that reads the facts and uses a month only when the stored stamp equals it, so no
    # trigger on the sheet table and no cursor is needed, and a sheet added, replaced or removed can never
    # leave an old conversion in use.
    class Valued
      SOURCES = %w[
        app/services/finance/fx/ledger_values.rb app/services/finance/fx/valuation.rb app/services/finance/fx/registry.rb
        app/services/finance/fx/snapshot.rb app/services/finance/fx/store.rb app/services/finance/amounts/sql.rb
        app/services/finance/materialization/valued.rb
      ].freeze
      SHEET_REACH_DAYS = 7
      ACCOUNT_KEY = "COALESCE(finance_transactions.bank_account_id, 0)".freeze
      MONTH = "DATE_TRUNC('month', finance_transactions.booked_on::timestamp)::date".freeze
      CANCELLED = "(finance_transactions.bank_posting_status = 'cancelled')".freeze

      class Fact < ActiveRecord::Base
        self.table_name = "finance_flow_valued_facts"
      end

      class Period < ActiveRecord::Base
        self.table_name = "finance_flow_valued_periods"
      end

      class << self
        def version
          @version ||= "v1-" + Digest::SHA256.hexdigest(SOURCES.map { |path| Rails.root.join(path).read }.join("\0") + Materialization.engine_version)[0, 24]
        end

        # SQL for the stamp of the month starting on the date expression `period`.
        def stamp_sql(period)
          <<~SQL.squish
            md5('#{version}' || COALESCE((SELECT string_agg(x.id || '@' || EXTRACT(EPOCH FROM x.synchronized_at)::text, ',' ORDER BY x.id)
              FROM finance_fx_snapshots x
              WHERE x.effective_on >= (#{period}) - #{SHEET_REACH_DAYS} AND x.effective_on < ((#{period}) + INTERVAL '1 month')::date), ''))
          SQL
        end

        def forget(user_id, periods: nil)
          [Fact, Period].each do |model|
            scope = model.where(user_id: Integer(user_id))
            scope = scope.where(period: periods) if periods
            scope.delete_all
          end
        end
      end

      def initialize(user_id, currency)
        @user_id, @currency = Integer(user_id), currency.to_s
      end

      def connection = ActiveRecord::Base.connection

      # Computes and stores the given months (first days). false when nothing was stored: another refresher or
      # builder of this owner is at work, or the owner's facts are behind the ledger. The caller then converts
      # row by row as before.
      #
      # Order matters. The owner lock keeps the refresher out, so a ledger change that commits while this
      # runs keeps its change-log row and the refresher deletes the month afterwards. The stamps are read
      # before any sheet is loaded: a sheet that changes in between makes the stored stamp older than the
      # sheets used, never newer, and the month is then recomputed.
      def build(months)
        months = months.map(&:to_date).uniq.sort
        return true if months.empty?
        State.transaction(requires_new: true) do
          next false unless lock && Materialization.fresh?(@user_id)
          stamps = stamps_for(months)
          rows = compute(months)
          [Fact, Period].each { |model| model.where(user_id: @user_id, target: @currency, period: months).delete_all }
          rows.each_slice(1000) { |slice| Fact.insert_all(slice) }
          now = Time.current
          Period.insert_all(months.map { |month| {user_id: @user_id, target: @currency, period: month, stamp: stamps.fetch(month), created_at: now} })
          true
        end
      end

      # Stored converted facts against a fresh computation, for the months whose stamp is current.
      # [status, differing months]: "ok", "busy", or "repaired" (the differing months were deleted; they are
      # computed again when next read).
      def verify(repair: true)
        State.transaction(requires_new: true) do
          next ["busy", []] unless lock && Materialization.fresh?(@user_id)
          current = Materialization.uncached do
            connection.select_values("SELECT p.period FROM finance_flow_valued_periods p WHERE p.user_id = #{@user_id} AND p.target = #{connection.quote(@currency)} AND p.stamp = #{self.class.stamp_sql("p.period")}")
          end.map(&:to_date)
          next ["ok", []] if current.empty?
          normal = ->(row) { [row[:period].to_date, row[:account_key], row[:kind], row[:category], row[:excluded], row[:cancelled], row[:value_sum]&.to_d, row[:first_id], row[:missing_ids].sort] }
          expected = compute(current).map(&normal)
          stored = Materialization.uncached { Fact.where(user_id: @user_id, target: @currency, period: current).to_a }.map { |fact| normal.call(fact.attributes.symbolize_keys) }
          differing = ((expected - stored) + (stored - expected)).map(&:first).uniq.sort
          next ["ok", []] if differing.empty?
          # An entry changed while the months were being computed: not a finding, the refresher handles it.
          next ["busy", []] unless Materialization.fresh?(@user_id)
          self.class.forget(@user_id, periods: differing) if repair
          [repair ? "repaired" : "mismatch", differing]
        end
      end

      private

      def lock
        connection.execute("SELECT pg_try_advisory_xact_lock(hashtextextended('finance_mz:owner:#{@user_id}', 0))").getvalue(0, 0).then { |held| held == true || held == "t" }
      end

      def stamps_for(months)
        list = months.map { |month| "#{connection.quote(month.iso8601)}::date" }.join(", ")
        Materialization.uncached do
          connection.select_rows("SELECT m.period, #{self.class.stamp_sql("m.period")} FROM unnest(ARRAY[#{list}]) AS m(period)")
        end.to_h { |period, stamp| [period.to_date, stamp] }
      end

      # Attribute hashes of the converted facts of these months, from the ledger as it is now.
      def compute(months)
        values = Fx::LedgerValues.new(currency: @currency)
        ranges = months.map { |month| "(finance_transactions.booked_on >= #{connection.quote(month.iso8601)} AND finance_transactions.booked_on < #{connection.quote(month.next_month.iso8601)})" }
        relation = Transaction.live.where(user_id: @user_id).where(ranges.join(" OR ")).where("NOT COALESCE(#{values.direct_condition}, FALSE)")
        sums = Materialization.uncached do
          values.grouped(relation, Arel.sql(ACCOUNT_KEY), Arel.sql(MONTH), :kind, :category, :excluded, Arel.sql(CANCELLED), direct: false)
        end
        (sums.keys | values.missing_by_key.keys).map do |key|
          account, month, kind, category, excluded, cancelled = key
          {user_id: @user_id, target: @currency, account_key: account, period: month, kind: kind, category: category, excluded: excluded, cancelled: cancelled,
           value_sum: (sums[key] if sums.key?(key)), first_id: values.first_seen[key], missing_ids: values.missing_by_key.fetch(key, [])}
        end
      end
    end
  end
end
