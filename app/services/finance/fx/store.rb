module Finance
  module Fx
    class Store
      class Sheet < ActiveRecord::Base
        self.table_name = "finance_fx_snapshots"
      end

      class State < ActiveRecord::Base
        self.table_name = "finance_fx_sync_states"
      end

      SELECTION_PREFIX = "selected:".freeze
      SELECTION_SEQUENCE = "selection_sequence".freeze
      SELECTED_FIRST = <<~SQL.squish.freeze
        (finance_fx_snapshots.id = (SELECT details->>'snapshot_id' FROM finance_fx_sync_states
          WHERE id = 'selected:' || to_char(finance_fx_snapshots.effective_on, 'YYYY-MM-DD'))) DESC NULLS LAST
      SQL
      ORDER = "effective_on DESC, #{SELECTED_FIRST}, (payload->>'provider' = 'Frankfurter') DESC, synchronized_at DESC, id DESC".freeze

      def with_lock
        Sheet.transaction(requires_new: true) do
          locked = Sheet.connection.select_value("SELECT pg_try_advisory_xact_lock(18276401, 92008)")
          locked ? yield : :busy
        end
      end

      # One request per distinct day across books. Retry dates without a successful archive
      # according to persistent backoff; successful weekend fallbacks also satisfy that date.
      def pending_history(on:, limit: 7)
        transaction_dates = Transaction.live.included.where(booked_on: ...on).select(:booked_on)
        pending_dates = PendingAccountingPost.where(rate_on: ...on).select("rate_on AS booked_on")
        Transaction.unscoped.from("(#{transaction_dates.to_sql} UNION #{pending_dates.to_sql}) finance_transactions")
          .where("NOT EXISTS (SELECT 1 FROM finance_fx_snapshots WHERE effective_on = finance_transactions.booked_on)")
          .where(<<~SQL.squish)
            NOT EXISTS (SELECT 1 FROM finance_fx_sync_states
              WHERE id = to_char(finance_transactions.booked_on, 'YYYY-MM-DD')
              AND (details ? 'succeeded_at' OR (details->>'retry_after')::timestamptz > CURRENT_TIMESTAMP))
          SQL
          .distinct.order(booked_on: :desc).limit(limit).pluck(:booked_on)
      end

      def health(key) = State.find_by(id: key)&.details

      def record(key, details)
        State.upsert({id: key, details: details}, unique_by: :id)
      end

      def save(snapshot, synchronized_at:)
        Sheet.insert_all([{id: snapshot.id, effective_on: snapshot.effective_on,
                           synchronized_at: synchronized_at, payload: snapshot.as_json}], unique_by: :id)
      end

      # The synchronizer holds the shared lock and commits this with its retry state.
      # Keep the selection outside the immutable rate evidence and advance only on a change.
      def publish(snapshot, synchronized_at:)
        save(snapshot, synchronized_at: synchronized_at)
        key = selection_key(snapshot.effective_on)
        previous = health(key) || {}
        return if previous["snapshot_id"] == snapshot.id
        sequence = selection_through + 1
        record(key, {"snapshot_id" => snapshot.id, "selection_revision" => sequence})
        record(SELECTION_SEQUENCE, {"revision" => sequence})
      end

      def archive_records(rows)
        selected = State.where(id: rows.map { |row| selection_key(row.effective_on) }.uniq).pluck(:id, :details).to_h
        rows.map do |row|
          choice = selected[selection_key(row.effective_on)]
          {snapshot: row.payload, synchronized_at: row.synchronized_at.iso8601(6)}.tap do |item|
            item[:selection_revision] = choice.fetch("selection_revision") if choice && choice["snapshot_id"] == row.id
          end
        end
      end

      def selection_through = (health(SELECTION_SEQUENCE) || {}).fetch("revision", 0)

      # Latest changes per effective day, including a correction outside the
      # routine recent archive. Old snapshots remain available to explicit IDs.
      def selection_page(after:, limit:)
        revision = "(details->>'selection_revision')::bigint"
        changes = State.where("id LIKE 'selected:%'").where("#{revision} > ?", after)
          .order(Arel.sql(revision)).limit(limit).pluck(:details)
        snapshots = Sheet.where(id: changes.map { |choice| choice.fetch("snapshot_id") }).index_by(&:id)
        changes.map do |choice|
          row = snapshots.fetch(choice.fetch("snapshot_id"))
          {snapshot: row.payload, synchronized_at: row.synchronized_at.iso8601(6), selection_revision: choice.fetch("selection_revision")}
        end
      end

      def recent(limit:)
        Sheet.order(Arel.sql("effective_on DESC, #{SELECTED_FIRST}, synchronized_at DESC, id DESC")).limit(limit)
      end

      def ordered(scope)
        scope.order(Arel.sql(ORDER))
      end

      def record_on(on:, id: nil)
        return Sheet.where(effective_on: ..on).find_by(id: id) if id
        latest_scope(on: on).first
      end

      # The rate sheets in force on a day, best first (#record_on takes the first). A relation, so a page can
      # send `latest_scope(on:).limit(1)` together with its other reads (BillieQueryPipeline).
      def latest_scope(on:)
        ordered(Sheet.where(effective_on: ..on))
      end

      def latest(on:, id: nil)
        row = record_on(on: on, id: id)
        row && snapshot_from(row)
      end

      # latest(on:) for many dates in one query: {date => Snapshot or nil}, with exactly the ordering
      # of record_on. Ledger aggregations used to issue one query per distinct transaction date.
      def latest_many(dates)
        dates = dates.compact.uniq
        return {} if dates.empty?
        rows = Sheet.find_by_sql([<<~SQL.squish, dates.map(&:iso8601)])
          SELECT requested.day AS requested_on, sheet.*
          FROM unnest(ARRAY[?]::date[]) AS requested(day)
          CROSS JOIN LATERAL (
            SELECT * FROM finance_fx_snapshots
            WHERE effective_on <= requested.day
            ORDER BY #{ORDER}
            LIMIT 1
          ) sheet
        SQL
        built = {}
        found = rows.to_h { |row| [row.requested_on.to_date, built[row.id] ||= snapshot_from(row)] }
        dates.to_h { |date| [date, found[date]] }
      end

      private

      def selection_key(day) = SELECTION_PREFIX + day.iso8601

      def snapshot_from(row)
        snapshot = Snapshot.new(**row.payload.symbolize_keys.except(:id, :rate_type))
        raise ArgumentError, "corrupt_snapshot" unless snapshot.id == row.id
        snapshot
      end
    end
  end
end
