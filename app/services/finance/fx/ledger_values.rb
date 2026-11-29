module Finance
  module Fx
    # Source priority is immutable transaction evidence, statement, then explicitly denominated account.
    # Aggregate posted amounts rounded at the individual transaction accounting boundary.
    class LedgerValues
      SOURCE = "COALESCE(finance_transactions.source_currency, finance_statements.currency, finance_bank_accounts.currency)"
      attr_reader :missing_ids, :evidence

      def initialize(currency:, store: Store.new, assumption_on: nil, snapshot: nil)
        @currency, @store, @assumption_on = currency, store, assumption_on
        @sheets = assumption_on ? {assumption_on => snapshot} : {}
        @missing_ids, @evidence = Set.new, {}
      end

      def grouped(scope, *keys)
        grouped = Hash.new(0.to_d)
        relation = scope.left_outer_joins(:statement, :bank_account)
        columns = keys + [:id, :booked_on, :amount, Arel.sql(SOURCE), :settlement_fx, :confirmed_fx]
        relation.pluck(*columns).each do |values|
          id, date, amount, from, settlement, confirmed = values.last(6)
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
    end
  end
end
