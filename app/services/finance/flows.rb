module Finance
  # Canonical reader of income, expense and spending totals (docs/campaigns/task-01/ARCHITECTURE.md §7).
  #
  # A Flows::Scope says which entries are meant in terms the materialization engine understands (owner, dates,
  # account, kinds, categories, counted or not), and can also produce the Active Record relation the readers
  # have always used. #grouped returns exactly what Fx::LedgerValues#grouped returns for that relation: the same
  # Hash, in the same key order, with the same `missing_ids` and `evidence` left on the LedgerValues it was
  # given. Semantics are therefore LedgerValues' and Amounts::Sql's; nothing is redefined here.
  #
  # With the engine on, the part LedgerValues sums in the database (entries denominated in the reporting currency
  # that need no rounding) comes from the monthly flow facts for every whole month of the range. Everything else
  # still goes through LedgerValues row by row, as before: the partial months at the ends of the range and
  # the entries that need conversion. Each row is converted and rounded on its own date and with its own
  # quote, so their sum cannot be kept per month without changing results.
  class Flows
    KEYS = {
      category: ["f.category", :category],
      kind: ["f.kind", :kind],
      month: ["f.period", Arel.sql("DATE_TRUNC('month', booked_on::timestamp)::date")],
      bank_account_id: ["NULLIF(f.account_key, 0)", :bank_account_id]
    }.freeze

    # kinds: nil (any kind) or a list. counted: true = Transaction.included (not excluded, a counted kind, not
    # cancelled); false = every live entry. categories: nil or a list of stored category names.
    Scope = Struct.new(:user_id, :from, :to, :account_id, :kinds, :categories, :counted, keyword_init: true) do
      def initialize(user_id:, from: nil, to: nil, account_id: nil, kinds: nil, categories: nil, counted: true)
        super(user_id: Integer(user_id), from: from, to: to, account_id: account_id, kinds: kinds&.map(&:to_s), categories: categories, counted: counted)
      end

      def with(**changes) = self.class.new(**to_h.merge(changes))

      # The relation the readers built by hand before this class existed.
      def relation
        scope = Transaction.live.where(user_id: user_id)
        scope = scope.where("booked_on >= ?", from) if from
        scope = scope.where("booked_on <= ?", to) if to
        scope = scope.where(bank_account_id: account_id) if account_id
        scope = scope.included if counted
        scope = scope.where(kind: kinds) if kinds
        scope = scope.where(category: categories) if categories
        scope
      end

      # [first day of the first whole month, first day after the last whole month] of the range, either nil when
      # that side is open; nil when the range holds no whole month.
      def whole_months
        first = from && ((from.day == 1) ? from : from.next_month.beginning_of_month)
        last = to && ((to == to.end_of_month) ? to + 1 : to.beginning_of_month)
        return if first && last && first >= last
        [first, last]
      end
    end

    attr_reader :values

    STATS = %i[transaction_count uncategorized_count tax_review_count excluded_count transfer_count period_start period_end].freeze

    class << self
      # Entry counts and the booking-date range of the counted entries for a scope's owner, dates and account
      # (kinds, categories and `counted` are not used): the figures Finance::Snapshot reports. Served from the
      # flow facts when the range is made of whole months; otherwise, and with the engine off, counted in the ledger.
      def stats(scope)
        scope = scope.with(kinds: nil, categories: nil, counted: false)
        live = -> { live_stats(scope) }
        months = scope.whole_months
        return live.call unless months && (scope.from.nil? || scope.from == months.first) && (scope.to.nil? || scope.to + 1 == months.last)
        Materialization.serve(scope.user_id, reader: "flow_stats", live: live, materialized: -> { stats_from_facts(scope, months) })
      end

      private

      def live_stats(scope)
        all = scope.relation
        included = all.included
        {transaction_count: all.count, uncategorized_count: included.where(category: "Uncategorized").count,
         tax_review_count: all.where(tax_review: true, excluded: false).count, excluded_count: all.where(excluded: true).count,
         transfer_count: all.where(kind: %w[transfer card_payment], excluded: false).count,
         period_start: included.minimum(:booked_on), period_end: included.maximum(:booked_on)}
      end

      def stats_from_facts(scope, months)
        reader = new(values: nil)
        connection = ActiveRecord::Base.connection
        included = "NOT f.excluded AND NOT f.cancelled AND f.kind IN (#{Domain::COUNTED_KINDS.map { |kind| connection.quote(kind) }.join(", ")})"
        row = connection.select_all(<<~SQL.squish, "Finance::Flows stats").first
          SELECT #{Materialization.fresh_sql(scope.user_id)} AS fresh,
            COALESCE(SUM(f.entries), 0)::bigint AS transaction_count,
            COALESCE(SUM(f.entries) FILTER (WHERE #{included} AND f.category = 'Uncategorized'), 0)::bigint AS uncategorized_count,
            COALESCE(SUM(f.tax_review_entries) FILTER (WHERE NOT f.excluded), 0)::bigint AS tax_review_count,
            COALESCE(SUM(f.entries) FILTER (WHERE f.excluded), 0)::bigint AS excluded_count,
            COALESCE(SUM(f.entries) FILTER (WHERE f.kind IN ('transfer', 'card_payment') AND NOT f.excluded), 0)::bigint AS transfer_count,
            MIN(f.first_on) FILTER (WHERE #{included}) AS period_start, MAX(f.last_on) FILTER (WHERE #{included}) AS period_end
          FROM (SELECT 1) AS one
          LEFT JOIN finance_flow_period_facts f ON #{reader.send(:facts_where, scope, *months)}
        SQL
        return [false, nil] unless row["fresh"] == true
        [true, STATS.to_h { |name| [name, row[name.to_s]] }]
      end
    end

    # evidence: false declares that the caller reads only the totals and `missing_ids`, not the per-entry
    # `evidence` of the LedgerValues it passed. Whole months of converted entries are then served from the
    # engine's converted facts (Materialization::Valued) instead of being converted again.
    def initialize(values:, evidence: true)
      @values, @evidence = values, evidence
    end

    def connection = ActiveRecord::Base.connection

    # keys: any of KEYS' names. One key gives {value => amount}, several give {[values] => amount}.
    def grouped(scope, *keys)
      live = -> { @values.grouped(scope.relation, *keys.map { |key| KEYS.fetch(key).last }) }
      months = scope.whole_months
      return live.call unless months && Fx::Registry::UNITS.key?(@values.currency)
      Materialization.serve(scope.user_id, reader: "flows", live: live,
        materialized: -> { from_facts(scope, keys, months) },
        same: ->(expected, actual) { expected.to_a == actual.to_a })
    end

    def sum(scope) = grouped(scope).values.sum(0.to_d)

    private

    # [fresh, Hash]. One statement over the facts, then one LedgerValues pass over what the facts do not hold.
    def from_facts(scope, keys, months)
      first, last = months
      valued = !@evidence && @values.standard?
      rows = read(scope, keys, first, last, valued)
      return [false, nil] unless rows
      if valued && (uncovered = parse_list(rows.first["uncovered"])).any?
        # Months whose converted facts are missing or were computed under other rate sheets: compute them
        # once, then read again. When that is not possible now, convert row by row as before.
        if Materialization::Valued.new(scope.user_id, @values.currency).build(uncovered.map { |day| Date.iso8601(day) })
          rows = read(scope, keys, first, last, valued)
          return [false, nil] unless rows
        end
        valued = false if parse_list(rows.first["uncovered"]).any?
      end
      sums, seen = {}, {}
      rows.each do |row|
        next if row["first_id"].nil? || (row["src"] == "v" && !valued)
        labels = keys.each_index.map { |index| row["k#{index}"] }
        key = keys.one? ? labels.first : labels
        sums[key] = sums.fetch(key, 0.to_d) + row["total"].to_d
        seen[key] = row["first_id"] if seen[key].nil? || row["first_id"] < seen[key]
      end
      missing = valued ? parse_list(rows.first["missing"]).map(&:to_i) : []
      rest, edges = remainder(scope, first, last, valued ? [] : parse_list(rows.first["residual_accounts"]).map(&:to_i))
      if rest
        @values.grouped(rest, *keys.map { |key| KEYS.fetch(key).last }, direct: edges).each { |key, amount| sums[key] = sums.fetch(key, 0.to_d) + amount }
        @values.first_seen.each { |key, id| seen[key] = id if seen[key].nil? || id < seen[key] }
      end
      @values.missing_ids.merge(missing)
      ordered = Hash.new(0.to_d)
      sums.keys.sort_by { |key| seen.fetch(key) }.each { |key| ordered[key] = sums[key] }
      [true, ordered]
    end

    # The rows of one facts statement, or nil when its snapshot was not fresh.
    def read(scope, keys, first, last, valued)
      rows = connection.select_all(facts_sql(scope, keys, first, last, valued), "Finance::Flows").to_a
      rows if rows.first&.fetch("fresh") == true
    end

    # One statement, so one snapshot: freshness, the directly summed entries per key (src d), the converted
    # entries per key (src v), the accounts that hold entries needing conversion, and - when converted facts
    # may be used - the months whose converted facts are not valid under the rate sheets as they are now.
    def facts_sql(scope, keys, first, last, valued)
      currency = connection.quote(@values.currency)
      where = facts_where(scope, first, last)
      owner = facts_where(Scope.new(user_id: scope.user_id, counted: false), first, last)
      residual = "(f.currency <> #{currency} OR f.entries > f.exact_entries)"
      select = keys.each_with_index.map { |key, index| "#{KEYS.fetch(key).first} AS k#{index}" }
      group = keys.any? ? "GROUP BY #{(1..keys.size).to_a.join(", ")}" : ""
      direct = <<~SQL.squish
        SELECT #{(select + ["'d' AS src", "SUM(f.exact_basis_sum) FILTER (WHERE f.currency = #{currency} AND f.exact_entries > 0) AS total",
          "MIN(f.exact_first_id) FILTER (WHERE f.currency = #{currency}) AS first_id"]).join(", ")}
        FROM finance_flow_period_facts f WHERE #{where} #{group}
      SQL
      converted = <<~SQL.squish
        SELECT #{(select + ["'v' AS src", "SUM(f.value_sum) AS total", "MIN(f.first_id) AS first_id"]).join(", ")}
        FROM finance_flow_valued_facts f WHERE #{where} AND f.target = #{currency} #{group}
      SQL
      uncovered = <<~SQL.squish
        (SELECT array_agg(m.period::text) FROM (SELECT DISTINCT f.period FROM finance_flow_period_facts f WHERE #{owner} AND #{residual}) m
          WHERE NOT EXISTS (SELECT 1 FROM finance_flow_valued_periods p
            WHERE p.user_id = #{scope.user_id} AND p.target = #{currency} AND p.period = m.period AND p.stamp = #{Materialization::Valued.stamp_sql("m.period")}))
      SQL
      missing = "(SELECT array_agg(u.missing_id) FROM finance_flow_valued_facts f, unnest(f.missing_ids) AS u(missing_id) WHERE #{where} AND f.target = #{currency})"
      <<~SQL.squish
        SELECT #{Materialization.fresh_sql(scope.user_id)} AS fresh,
          (SELECT array_agg(DISTINCT f.account_key) FROM finance_flow_period_facts f WHERE #{where} AND #{residual}) AS residual_accounts,
          #{valued ? uncovered : "NULL"} AS uncovered, #{valued ? missing : "NULL"} AS missing,
          g.*
        FROM (SELECT 1) AS one
        LEFT JOIN (#{valued ? "(#{direct}) UNION ALL (#{converted})" : direct}) g ON TRUE
      SQL
    end

    def facts_where(scope, first, last)
      parts = ["f.user_id = #{scope.user_id}"]
      parts << "f.period >= #{connection.quote(first.iso8601)}::date" if first
      parts << "f.period < #{connection.quote(last.iso8601)}::date" if last
      parts << "f.account_key = #{Integer(scope.account_id)}" if scope.account_id
      parts << "NOT f.excluded AND NOT f.cancelled AND f.kind IN (#{quoted(Domain::COUNTED_KINDS)})" if scope.counted
      parts << "f.kind IN (#{quoted(scope.kinds)})" if scope.kinds
      parts << "f.category IN (#{quoted(scope.categories)})" if scope.categories
      parts.join(" AND ")
    end

    def quoted(list) = list.empty? ? "NULL" : list.map { |value| connection.quote(value.to_s) }.join(", ")

    # The entries the facts did not answer for: partial months at either end of the range, and entries in whole
    # months that LedgerValues converts row by row (only in the accounts whose facts report such entries).
    # [relation, whether it includes partial months (which may hold directly summable entries)]; nil when
    # there is nothing left.
    def remainder(scope, first, last, residual_accounts)
      conditions = []
      conditions << "booked_on < #{connection.quote(first.iso8601)}" if first && scope.from && scope.from < first
      conditions << "booked_on >= #{connection.quote(last.iso8601)}" if last && scope.to && scope.to >= last
      edges = conditions.any?
      if residual_accounts.any?
        ids = residual_accounts - [0]
        accounts = []
        accounts << "finance_transactions.bank_account_id IN (#{ids.join(", ")})" if ids.any?
        accounts << "finance_transactions.bank_account_id IS NULL" if residual_accounts.include?(0)
        whole = ["(#{accounts.join(" OR ")})", "NOT COALESCE(#{@values.direct_condition}, FALSE)"]
        whole << "booked_on >= #{connection.quote(first.iso8601)}" if first
        whole << "booked_on < #{connection.quote(last.iso8601)}" if last
        conditions << "(#{whole.join(" AND ")})"
      end
      return if conditions.empty?
      [scope.relation.left_outer_joins(:statement, :bank_account).where(conditions.join(" OR ")), edges]
    end

    # A PostgreSQL array of plain values as strings, whether the driver decoded it or not.
    def parse_list(value)
      return [] if value.nil?
      (value.is_a?(String) ? value.delete("{}").split(",") : value).map(&:to_s)
    end
  end
end
