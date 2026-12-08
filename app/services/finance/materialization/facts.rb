module Finance
  module Materialization
    # The one definition of what a fact row is. The same SELECTs build an owner's facts from nothing, recompute
    # the buckets a change touched, and are what the Verifier compares stored facts against.
    #
    # Amount rules are Finance::Amounts::Sql's and the live filter is Transaction.live's, restated on the alias
    # `t` with the joins `a` (bank account) and `s` (statement). Sums are exact, in each row's own denomination:
    # nothing is converted and nothing is rounded.
    module Facts
      LIVE = "t.deleted_at IS NULL AND t.superseded_by_id IS NULL AND t.settled_into_id IS NULL".freeze
      CURRENCY = "COALESCE(t.settled_currency, t.source_currency, s.currency, a.currency)".freeze
      POSTED = Amounts::Sql::POSTED_AMOUNT.gsub("#{Amounts::Sql::T}.", "t.").freeze
      BASIS = Amounts::Sql::BASIS_AMOUNT.gsub("#{Amounts::Sql::T}.", "t.").freeze
      CONFIRMED = "((t.settlement_status = 'not_required' AND t.bank_posting_status IN ('posted','reversed')) OR t.settled_amount IS NOT NULL)".freeze
      PERIOD = "date_trunc('month', t.booked_on)::date".freeze
      ACCOUNT_COLUMNS = %w[user_id bank_account_id currency period entries posted_sum confirmed_rows last_on last_adjustment_on statement_currencies].freeze
      FLOW_COLUMNS = %w[user_id account_key period currency kind category excluded cancelled entries basis_sum exact_entries exact_basis_sum
        tax_review_entries first_on last_on first_id exact_first_id].freeze
      # More dirty buckets than this in one refresh: rebuild the owner instead.
      MAX_KEYS = 600

      module_function

      # Minor-unit digits of a row's denomination, NULL for a code the registry does not know.
      def places_sql
        @places_sql ||= begin
          cases = Fx::Registry::UNITS.group_by { |_, places| Integer(places) }.sort.map do |places, pairs|
            "WHEN #{CURRENCY} IN (#{pairs.map { |code, _| "'#{code.gsub(/[^A-Za-z0-9]/, "")}'" }.join(", ")}) THEN #{places}"
          end
          "(CASE #{cases.join(" ")} END)"
        end
      end

      # The row needs no rounding at its currency's precision: what Fx::LedgerValues sums in the database when
      # the row's denomination is the reporting currency.
      def exact_sql = "COALESCE(#{BASIS} = ROUND(#{BASIS}, #{places_sql}), FALSE)"

      # `source`: finance_transactions, or a relation of the same shape holding only the rows to aggregate.
      def account_select(source, where: nil)
        <<~SQL.squish
          SELECT t.user_id, t.bank_account_id, COALESCE(#{CURRENCY}, '') AS currency, #{PERIOD} AS period,
            COUNT(*) AS entries, COALESCE(SUM(#{POSTED}), 0) AS posted_sum, COUNT(*) FILTER (WHERE #{CONFIRMED}) AS confirmed_rows,
            MAX(t.booked_on) AS last_on, MAX(t.booked_on) FILTER (WHERE t.kind = 'adjustment') AS last_adjustment_on,
            COALESCE(array_agg(DISTINCT s.currency ORDER BY s.currency) FILTER (WHERE s.id IS NOT NULL), '{}') AS statement_currencies
          FROM #{source} t
          INNER JOIN finance_bank_accounts a ON a.id = t.bank_account_id
          LEFT OUTER JOIN finance_statements s ON s.id = t.statement_id
          WHERE #{LIVE}#{" AND #{where}" if where}
          GROUP BY 1, 2, 3, 4
        SQL
      end

      def flow_select(source, where: nil)
        exact = exact_sql
        <<~SQL.squish
          SELECT t.user_id, COALESCE(t.bank_account_id, 0) AS account_key, #{PERIOD} AS period, COALESCE(#{CURRENCY}, '') AS currency,
            t.kind, t.category, t.excluded, (t.bank_posting_status = 'cancelled') AS cancelled,
            COUNT(*) AS entries, COALESCE(SUM(#{BASIS}), 0) AS basis_sum,
            COUNT(*) FILTER (WHERE #{exact}) AS exact_entries, COALESCE(SUM(#{BASIS}) FILTER (WHERE #{exact}), 0) AS exact_basis_sum,
            COUNT(*) FILTER (WHERE t.tax_review) AS tax_review_entries,
            MIN(t.booked_on) AS first_on, MAX(t.booked_on) AS last_on, MIN(t.id) AS first_id, MIN(t.id) FILTER (WHERE #{exact}) AS exact_first_id
          FROM #{source} t
          LEFT OUTER JOIN finance_bank_accounts a ON a.id = t.bank_account_id
          LEFT OUTER JOIN finance_statements s ON s.id = t.statement_id
          WHERE #{LIVE}#{" AND #{where}" if where}
          GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
        SQL
      end

      # WITH clause defining `k` (the dirty buckets) and `src` (the owner's live rows in them).
      # keys: [[account_key, period Date], ...]; account key 0 stands for rows without an account.
      def keyed_source(user_id, keys)
        connection = ActiveRecord::Base.connection
        accounts = keys.map { |account, _| Integer(account) }.join(", ")
        periods = keys.map { |_, period| connection.quote(period.to_date.iso8601) }.join(", ")
        id = Integer(user_id)
        <<~SQL.squish
          WITH k AS (SELECT DISTINCT account_key, period FROM unnest(ARRAY[#{accounts}]::bigint[], ARRAY[#{periods}]::date[]) AS u(account_key, period)),
          src AS (
            SELECT t.* FROM k JOIN finance_transactions t
              ON t.bank_account_id = k.account_key AND t.booked_on >= k.period AND t.booked_on < (k.period + INTERVAL '1 month')::date
             WHERE k.account_key <> 0 AND t.user_id = #{id}
            UNION ALL
            SELECT t.* FROM k JOIN finance_transactions t
              ON t.bank_account_id IS NULL AND t.booked_on >= k.period AND t.booked_on < (k.period + INTERVAL '1 month')::date
             WHERE k.account_key = 0 AND t.user_id = #{id}
          )
        SQL
      end
    end
  end
end
