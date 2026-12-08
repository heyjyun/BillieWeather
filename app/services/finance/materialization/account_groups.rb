module Finance
  module Materialization
    # The rows of Finance::AccountFacts' one statement, computed from the monthly account facts instead of the
    # whole ledger: same columns, same values (test/services/finance/materialization/account_groups_test.rb
    # compares the two over generated ledgers).
    #
    # AccountFacts sums posted amounts up to several dates per account: today, the account's opening date, its
    # latest observed statement and its latest known statement. Each such sum is
    #
    #   Σ facts of the months before the date's month  +  Σ ledger rows from the first of that month to the date
    #
    # so a read touches a few fact rows per account and month, plus the ledger rows of at most five boundary
    # months per account, whatever the length of the history. "After X up to Y" sums are differences of two
    # such sums.
    #
    # The statement also returns `fresh` (Materialization.fresh_sql) in the same snapshot; rows are only
    # meaningful when it is true.
    class AccountGroups
      COLUMNS = %w[account_id currency entries last_on last_adjustment_on mixed to_today to_today_after_opening after_observation
        to_evidence to_evidence_after_opening native_rows native_rows_after_opening].freeze

      # cutoffs: [[account_id, observed_on or nil, evidence_on or nil], ...] as AccountFacts computes them.
      def initialize(user_id:, today:, profile_currency:, cutoffs:)
        @user_id, @today, @profile_currency, @cutoffs = Integer(user_id), today, profile_currency, cutoffs
      end

      def connection = ActiveRecord::Base.connection

      # [fresh, rows] where rows are Hashes with the keys of COLUMNS.
      def call
        rows = connection.select_all(sql, "Finance::Materialization::AccountGroups").to_a
        fresh = rows.first&.fetch("fresh") == true
        [fresh, rows.reject { |row| row["account_id"].nil? }.map { |row| row.slice(*COLUMNS) }]
      end

      def sql
        @sql ||= begin
          date = ->(value) { value ? "#{connection.quote(value.iso8601)}::date" : "NULL::date" }
          values = @cutoffs.map { |id, observation, evidence| "(#{Integer(id)}::bigint, #{date.call(observation)}, #{date.call(evidence)})" }
          values = ["(NULL::bigint, NULL::date, NULL::date)"] if values.empty?
          today = date.call(@today)
          confirmed = Facts::CONFIRMED
          currency = "COALESCE(t.settled_currency, t.source_currency, s.currency, c.currency)"
          # Starts with SELECT, not WITH: BillieQueryPipeline sends raw SQL ahead only when it is a plain SELECT.
          <<~SQL.squish
            SELECT * FROM (WITH acc AS (
              SELECT a.id, a.currency, a.opening_balance_on AS opening_on, v.observed_on, v.evidence_on
              FROM finance_bank_accounts a
              LEFT JOIN (VALUES #{values.join(", ")}) AS v(account_id, observed_on, evidence_on) ON v.account_id = a.id
              WHERE a.user_id = #{@user_id}
            ),
            cut AS (
              SELECT id AS account_id, currency, 'today' AS tag, #{today} AS d FROM acc
              UNION ALL SELECT id, currency, 'opening', LEAST(opening_on, #{today}) FROM acc WHERE opening_on IS NOT NULL
              UNION ALL SELECT id, currency, 'observed', LEAST(observed_on, #{today}) FROM acc WHERE observed_on IS NOT NULL
              UNION ALL SELECT id, currency, 'evidence', evidence_on FROM acc WHERE evidence_on IS NOT NULL
              UNION ALL SELECT id, currency, 'ev_open', LEAST(opening_on, evidence_on) FROM acc WHERE opening_on IS NOT NULL AND evidence_on IS NOT NULL
            ),
            cum AS (
              SELECT c.account_id, x.currency, c.tag, SUM(x.posted) AS posted, SUM(x.confirmed) AS confirmed, MAX(x.adjusted_on) AS adjusted_on
              FROM cut c
              CROSS JOIN LATERAL (
                SELECT f.currency, f.posted_sum AS posted, f.confirmed_rows AS confirmed, f.last_adjustment_on AS adjusted_on
                FROM finance_account_period_facts f
                WHERE f.user_id = #{@user_id} AND f.bank_account_id = c.account_id AND f.period < date_trunc('month', c.d)::date
                UNION ALL
                SELECT COALESCE(#{currency}, ''), #{Facts::POSTED}, (CASE WHEN #{confirmed} THEN 1 ELSE 0 END),
                  (CASE WHEN t.kind = 'adjustment' THEN t.booked_on END)
                FROM finance_transactions t
                LEFT OUTER JOIN finance_statements s ON s.id = t.statement_id
                WHERE t.user_id = #{@user_id} AND t.bank_account_id = c.account_id AND #{Facts::LIVE}
                  AND t.booked_on >= date_trunc('month', c.d)::date AND t.booked_on <= c.d
              ) x
              GROUP BY 1, 2, 3
            ),
            tot AS (
              SELECT f.bank_account_id AS account_id, f.currency, SUM(f.entries) AS entries, MAX(f.last_on) AS last_on,
                COALESCE(bool_or(EXISTS (SELECT 1 FROM unnest(f.statement_currencies) AS held(code)
                                         WHERE held.code <> COALESCE(acc.currency, #{connection.quote(@profile_currency)}))), FALSE) AS mixed
              FROM finance_account_period_facts f
              INNER JOIN acc ON acc.id = f.bank_account_id
              WHERE f.user_id = #{@user_id}
              GROUP BY 1, 2
            )
            SELECT #{Materialization.fresh_sql(@user_id)} AS fresh, g.*
            FROM (SELECT 1) AS one
            LEFT JOIN (
              SELECT tot.account_id, NULLIF(tot.currency, '') AS currency, tot.entries, tot.last_on, ct.adjusted_on AS last_adjustment_on, tot.mixed,
                COALESCE(ct.posted, 0) AS to_today,
                (CASE WHEN acc.opening_on IS NULL THEN 0 ELSE COALESCE(ct.posted, 0) - COALESCE(co.posted, 0) END) AS to_today_after_opening,
                (CASE WHEN acc.observed_on IS NULL THEN 0 ELSE COALESCE(ct.posted, 0) - COALESCE(cb.posted, 0) END) AS after_observation,
                COALESCE(ce.posted, 0) AS to_evidence,
                (CASE WHEN acc.opening_on IS NULL OR acc.evidence_on IS NULL THEN 0 ELSE COALESCE(ce.posted, 0) - COALESCE(cx.posted, 0) END) AS to_evidence_after_opening,
                COALESCE(ct.confirmed, 0) AS native_rows,
                (CASE WHEN acc.opening_on IS NULL THEN 0 ELSE COALESCE(ct.confirmed, 0) - COALESCE(co.confirmed, 0) END) AS native_rows_after_opening
              FROM tot
              INNER JOIN acc ON acc.id = tot.account_id
              LEFT JOIN cum ct ON ct.account_id = tot.account_id AND ct.currency = tot.currency AND ct.tag = 'today'
              LEFT JOIN cum co ON co.account_id = tot.account_id AND co.currency = tot.currency AND co.tag = 'opening'
              LEFT JOIN cum cb ON cb.account_id = tot.account_id AND cb.currency = tot.currency AND cb.tag = 'observed'
              LEFT JOIN cum ce ON ce.account_id = tot.account_id AND ce.currency = tot.currency AND ce.tag = 'evidence'
              LEFT JOIN cum cx ON cx.account_id = tot.account_id AND cx.currency = tot.currency AND cx.tag = 'ev_open'
            ) g ON TRUE) facts
          SQL
        end
      end
    end
  end
end
