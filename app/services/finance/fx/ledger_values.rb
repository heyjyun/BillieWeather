module Finance
  module Fx
    # Source priority is the confirmed bank settlement, then immutable transaction evidence, statement, then the
    # explicitly denominated account. The amount basis is the confirmed settlement when there is one, else the
    # recorded amount (a pending entry's estimate): Finance::Amounts::Sql, docs/architecture/multi-currency-ledger.md §4.
    # Aggregate posted amounts rounded at the individual transaction accounting boundary.
    class LedgerValues
      SOURCE = Amounts::Sql.currency
      AMOUNT = Amounts::Sql::BASIS_AMOUNT
      # `first_seen`: {key => smallest transaction id} of the latest #grouped call (the order of its keys).
      # `missing_by_key`: {key => [ids without a valuation]} of the latest #grouped call.
      attr_reader :missing_ids, :evidence, :currency, :first_seen, :missing_by_key

      def initialize(currency:, store: Store.new, assumption_on: nil, snapshot: nil)
        @currency, @store, @assumption_on = currency, store, assumption_on
        @sheets = assumption_on ? {assumption_on => snapshot} : {}
        @missing_ids, @evidence = Set.new, {}
      end

      # Rows already denominated in the reporting currency whose amount needs no rounding at its precision are an
      # identity conversion (Valuation#calculate: rate 1, no evidence, never missing), so their sum is the database's
      # SUM. Everything else - other currencies, no currency, amounts finer than the currency's minor unit - is
      # converted row by row exactly as before. The two sets partition the scope. A year of one-currency history
      # used to be plucked and converted row by row several times per page.
      # `direct: false` skips the database sum for a scope known to hold no such rows (Finance::Flows passes the
      # rows its facts did not answer for); the result is the same, one statement less.
      def grouped(scope, *keys, direct: true)
        relation = scope.left_outer_joins(:statement, :bank_account)
        direct, first_seen = direct ? direct_sums(relation, keys) : nil
        @first_seen = first_seen ||= {}
        @missing_by_key = {}
        grouped = Hash.new(0.to_d)
        relation = relation.where("NOT COALESCE(#{direct_condition}, FALSE)") if direct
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
            first_seen[key] = id if first_seen[key].nil? || id < first_seen[key]
            @evidence[id] = converted unless from == @currency
          else
            @missing_ids.add(id)
            (@missing_by_key[key] ||= []) << id
          end
        end
        return grouped unless direct
        direct.each { |key, amount| grouped[key] += amount }
        # Keys in the order of each group's first entry, as the row-by-row pass produced them.
        ordered = Hash.new(0.to_d)
        grouped.keys.sort_by { |key| first_seen.fetch(key) }.each { |key| ordered[key] = grouped[key] }
        ordered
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

      # Values each entry on its own date from the stored rate sheets: no assumed valuation day and no
      # substituted store. Only then is a conversion a function of the entry and the sheets alone, which is
      # what the materialized converted facts rely on (Finance::Materialization::Valued).
      def standard? = @assumption_on.nil? && @store.instance_of?(Store)

      # SQL predicate of the rows #grouped sums in the database (see there). NULL when the row has no currency.
      # Public for Finance::Flows, which takes those sums from the materialized facts instead.
      def direct_condition
        places = Integer(Registry::UNITS.fetch(@currency))
        "#{SOURCE} = #{Transaction.connection.quote(@currency)} AND #{AMOUNT} = ROUND(#{AMOUNT}, #{places})"
      end

      private

      # [{key => BigDecimal}, {key => smallest id}] for the directly summed rows, or nil when the scope cannot be
      # grouped as it is (own grouping, limit, offset, distinct, select or order) or the currency is unknown.
      def direct_sums(relation, keys)
        return unless Registry::UNITS.key?(@currency)
        return if relation.group_values.any? || relation.limit_value || relation.offset_value || relation.distinct_value ||
          relation.select_values.any? || relation.order_values.any? || relation.having_clause.any?
        sums, first_seen = {}, {}
        matching = relation.where("COALESCE(#{direct_condition}, FALSE)")
        matching = matching.group(*keys) if keys.any?
        matching.pluck(*keys, Arel.sql("SUM(#{AMOUNT})"), Arel.sql("MIN(finance_transactions.id)")).each do |values|
          next if values[-1].nil? # no keys and no rows: the aggregate still returns one empty row
          labels = values.first(keys.size)
          key = keys.one? ? labels.first : labels
          sums[key] = values[-2].to_d
          first_seen[key] = values[-1]
        end
        [sums, first_seen]
      end

      # One query for every rate sheet the rows need, instead of one per distinct date in convert.
      def prefetch_sheets(dates)
        return if @assumption_on
        missing = dates.uniq.reject { |date| @sheets.key?(date) }
        @sheets.merge!(@store.latest_many(missing)) if missing.any?
      end
    end
  end
end
