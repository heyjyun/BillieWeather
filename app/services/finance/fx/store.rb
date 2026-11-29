module Finance
  module Fx
    class Store
      class Sheet < ActiveRecord::Base
        self.table_name = "finance_fx_snapshots"
      end

      class State < ActiveRecord::Base
        self.table_name = "finance_fx_sync_states"
      end

      def with_lock
        Sheet.transaction do
          locked = Sheet.connection.select_value("SELECT pg_try_advisory_xact_lock(18276401, 92008)")
          locked ? yield : :busy
        end
      end

      def health(key) = State.find_by(id: key)&.details

      def record(key, details)
        State.upsert({id: key, details: details}, unique_by: :id)
      end

      def save(snapshot, synchronized_at:)
        Sheet.insert_all([{id: snapshot.id, effective_on: snapshot.effective_on,
          synchronized_at: synchronized_at, payload: snapshot.as_json}], unique_by: :id)
      end

      def record_on(on:, id: nil)
        scope = Sheet.where(effective_on: ..on)
        id ? scope.find_by(id: id) : scope.order(effective_on: :desc, synchronized_at: :desc, id: :desc).first
      end

      def latest(on:, id: nil)
        row = record_on(on: on, id: id)
        return unless row
        snapshot = Snapshot.new(**row.payload.symbolize_keys.except(:id, :rate_type))
        raise ArgumentError, "corrupt_snapshot" unless snapshot.id == row.id
        snapshot
      end
    end
  end
end
