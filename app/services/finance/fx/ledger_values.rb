module Finance
  module Fx
    # Source priority is the confirmed bank settlement, then immutable transaction evidence, statement, then the
    # explicitly denominated account. The amount basis is the confirmed settlement when there is one, else the
    # recorded amount (a pending entry's estimate): Finance::Amounts::Sql, docs/architecture/multi-currency-ledger.md §4.
    # Aggregate posted amounts rounded at the individual transaction accounting boundary.
    class LedgerValues
      SOURCE = Amounts::Sql.currency
      AMOUNT = Amounts::Sql::BASIS_AMOUNT
      attr_reader :missing_ids, :evidence

      def initialize(currency:, store: Store.new, assumption_on: nil, snapshot: nil)
        @currency, @store, @assumption_on = currency, store, assumption_on
        @sheets = assumption_on ? {assumption_on => snapshot} : {}
        @missing_ids, @evidence = Set.new, {}
      end

      def grouped(scope, *keys)
        grouped = Hash.new(0.to_d)
        relation = scope.left_outer_joins(:statement, :bank_account)
        columns = keys + [:id, :booked_on, Arel.sql(AMOUNT), Arel.sql(SOURCE), :settlement_fx, :confirmed_fx, Arel.sql("finance_transactions.settled_currency IS NOT NULL")]
        rows = relation.pluck(*columns)
        prefetch_sheets(rows.filter_map { |values| values[-6] if values[-4] != @currency })
        rows.each do |values|
          id, date, amount, from, settlement, confirmed, settled = values.last(7)
          # A transaction-specific quote describes the recorded denomination; once the bank settled in its own
          # currency, the settlement is the fact and the older quote no longer applies to this pair.
          settlement = confirmed = nil if settled
          labels = values.first(keys.size)
          key = keys.one? ? labels.first : labels
          converted = convert(date, amount, from, settlement, confirmed)
          if converted[:converted_amount]
            grouped[key] += BigDecimal(converted[:converted_amount])
            @evidence[id] = converted unless from == @currency
          else
            @missing_ids.add(id)
          end
        end
        grouped
      end

      def convert(date, amount, from, settlement = nil, confirmed = nil)
        on = @assumption_on || date
        if from != @currency && !@sheets.key?(on)
          @sheets[on] = @store.latest(on: on)
        end
        sheet = @sheets[on]
        sheet = nil if sheet && !@assumption_on && on - sheet.effective_on > 7
        Valuation.new(snapshot: sheet, on: on).convert(amount: amount, from: from, to: @currency,
          settlement: (settlement&.symbolize_keys unless @assumption_on), confirmed: (confirmed&.symbolize_keys unless @assumption_on))
      end

      def sum(scope) = grouped(scope).values.sum(0.to_d)

      private

      # One query for every rate sheet the rows need, instead of one per distinct date in convert.
      def prefetch_sheets(dates)
        return if @assumption_on
        missing = dates.uniq.reject { |date| @sheets.key?(date) }
        @sheets.merge!(@store.latest_many(missing)) if missing.any?
      end
    end
  end
end
