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

    def initialize(values:)
      @values = values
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
      rows = connection.select_all(facts_sql(scope, keys, first, last), "Finance::Flows").to_a
      return [false, nil] unless rows.first&.fetch("fresh") == true
      sums, seen = {}, {}
      residual_accounts = nil
      rows.each do |row|
        residual_accounts ||= parse_ids(row["residual_accounts"])
        next if row["direct_first"].nil?
        labels = keys.each_index.map { |index| row["k#{index}"] }
        key = keys.one? ? labels.first : labels
        sums[key] = row["direct_sum"].to_d
        seen[key] = row["direct_first"]
      end
      rest, edges = remainder(scope, first, last, residual_accounts || [])
      if rest
        @values.grouped(rest, *keys.map { |key| KEYS.fetch(key).last }, direct: edges).each { |key, amount| sums[key] = sums.fetch(key, 0.to_d) + amount }
        @values.first_seen.each { |key, id| seen[key] = id if seen[key].nil? || id < seen[key] }
      end
      ordered = Hash.new(0.to_d)
      sums.keys.sort_by { |key| seen.fetch(key) }.each { |key| ordered[key] = sums[key] }
      [true, ordered]
    end

    def facts_sql(scope, keys, first, last)
      currency = connection.quote(@values.currency)
      where = facts_where(scope, first, last)
      select = keys.each_with_index.map { |key, index| "#{KEYS.fetch(key).first} AS k#{index}" }
      group = keys.any? ? "GROUP BY #{(1..keys.size).to_a.join(", ")}" : ""
      <<~SQL.squish
        SELECT #{Materialization.fresh_sql(scope.user_id)} AS fresh,
          (SELECT array_agg(DISTINCT f.account_key) FROM finance_flow_period_facts f
            WHERE #{where} AND (f.currency <> #{currency} OR f.entries > f.exact_entries)) AS residual_accounts,
          g.*
        FROM (SELECT 1) AS one
        LEFT JOIN (
          SELECT #{(select + ["SUM(f.exact_basis_sum) FILTER (WHERE f.currency = #{currency} AND f.exact_entries > 0) AS direct_sum",
            "MIN(f.exact_first_id) FILTER (WHERE f.currency = #{currency}) AS direct_first"]).join(", ")}
          FROM finance_flow_period_facts f
          WHERE #{where}
          #{group}
        ) g ON TRUE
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

    def parse_ids(value)
      return [] if value.nil?
      (value.is_a?(String) ? value.delete("{}").split(",") : value).map(&:to_i)
    end
  end
end
