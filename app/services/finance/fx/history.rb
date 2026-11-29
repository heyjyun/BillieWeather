module Finance
  module Fx
    class History
      def initialize(store: Store.new)
        @store = store
      end

      # Read-only. Callers warming the archive use the batch sync job separately.
      # Supplying a revision pins report reproduction, including after provider corrections.
      def convert(on:, amount:, from:, to:, snapshot_id: nil, settlement: nil, confirmed: nil)
        day = Date.iso8601(on.to_s)
        sheet = @store.latest(on: day, id: snapshot_id) unless from == to
        sheet = nil if sheet && day - sheet.effective_on > 7
        Valuation.new(snapshot: sheet, on: day).convert(amount: amount, from: from, to: to,
          settlement: settlement, confirmed: confirmed)
      end
    end
  end
end
