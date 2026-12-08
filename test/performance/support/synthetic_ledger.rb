require "digest"

module BilliePerf
  # Deterministic synthetic ledgers for performance work. Local test database only: every row belongs to the
  # user passed in, and nothing here may ever run against Development or Production data.
  #
  #   L1  1,000 entries /  10 accounts     L3    100,000 entries / 100 accounts
  #   L2 10,000 entries /  30 accounts     L4  1,000,000 entries / 300 accounts
  #
  # Shape (chosen to exercise the real read paths, not to flatter them):
  # * five years of history ending today; ~1 % trashed rows, a few pending rows in the last days;
  # * half of the accounts are imported (monthly statements, closing balances equal to the ledger), half manual
  #   with a dated opening-balance snapshot; one in ten is EUR and one in ten JPY;
  # * 2 % of the entries on USD accounts carry a foreign original amount (multi-currency readers);
  # * one FX sheet per month, so date-keyed rate lookups have something to find.
  class SyntheticLedger
    LEVELS = {"L1" => [1_000, 10], "L2" => [10_000, 30], "L3" => [100_000, 100], "L4" => [1_000_000, 300]}.freeze
    DAYS = 1826
    TYPES = %w[checking savings credit_card cash checking investment loan savings credit_card payment_app].freeze
    CATEGORIES = ["Groceries", "Dining", "Transport", "Housing", "Utilities", "Health", "Shopping", "Entertainment", "Travel",
      "Insurance", "Education", "Subscriptions", "Gifts", "Fees", "Taxes", "Personal care", "Pets", "Uncategorized"].freeze

    attr_reader :user, :transactions, :accounts

    def self.level(name) = LEVELS.fetch(name.to_s.upcase) { raise ArgumentError, "unknown level #{name}" }

    def initialize(user:, transactions:, accounts:, today: nil)
      raise "synthetic ledgers are for the test environment only" unless Rails.env.test?
      @user, @transactions, @accounts = user, Integer(transactions), Integer(accounts)
      @today = today || user.finance_today
      @start = @today - (DAYS - 1)
    end

    def generate!
      Finance::Profile.find_or_create_by!(user: @user)
      create_fx_sheets
      ids = create_accounts
      create_statements(ids)
      create_transactions(ids)
      # Statistics first: without them the planner has chosen a plan for close_statements that ran for minutes.
      connection.execute("ANALYZE finance_transactions, finance_statements, finance_bank_accounts")
      close_statements
      connection.execute("ANALYZE finance_transactions, finance_statements, finance_bank_accounts")
      self
    end

    private

    def connection = ActiveRecord::Base.connection

    def uid = Integer(@user.id)

    def imported?(index) = index.even?

    def currency(index) = {7 => "EUR", 9 => "JPY"}.fetch(index % 10, "USD")

    def create_fx_sheets
      store = Finance::Fx::Store.new
      (0..60).each do |months|
        day = (@today << months).beginning_of_month
        day = @today if months.zero?
        drift = (months % 7) / 100.0
        snapshot = Finance::Fx::Snapshot.new(base: "USD", effective_on: day.iso8601, provider: "Synthetic",
          fetched_at: Time.utc(day.year, day.month, day.day, 23).iso8601,
          rates: {"EUR" => format("%.4f", 0.90 + drift), "JPY" => format("%.2f", 150 + months % 9), "GBP" => format("%.4f", 0.78 + drift)})
        store.save(snapshot, synchronized_at: Time.utc(day.year, day.month, day.day, 23))
      end
    end

    def create_accounts
      now = Time.current
      rows = (0...@accounts).map do |i|
        type = TYPES[i % TYPES.size]
        kind = if Finance::Domain.liability?(type) then "credit"
        elsif %w[checking savings].include?(type) then "cash"
        else
          "unknown"
        end
        imported = imported?(i)
        {user_id: uid, name: imported ? "Checking" : "Synthetic #{type} #{i}", custom_name: "Synthetic #{type} #{i}", account_type: type, kind: kind,
         currency: currency(i), manual: !imported, bank_name: (imported ? "Synthetic Bank #{i % 7}" : nil), last4: (imported ? format("%04d", i) : nil),
         identity_key: (imported ? Digest::SHA256.hexdigest("perf-#{uid}-#{i}") : nil),
         opening_balance: (imported ? 0 : 1000 + i * 10), opening_balance_on: (imported ? nil : @start - 1), balance_snapshot: !imported,
         balance_source: imported ? "statement_import" : "manual", sort_order: i, archived_at: ((i % 25 == 24) ? now : nil),
         include_in_net_worth: i % 15 != 14, created_at: now, updated_at: now}
      end
      Finance::BankAccount.insert_all!(rows)
      Finance::BankAccount.where(user_id: uid).order(:sort_order).pluck(:id)
    end

    # One statement per imported account and month; closing balances are filled in by close_statements.
    def create_statements(ids)
      imported = ids.each_with_index.select { |_, i| imported?(i) }
      return if imported.empty?
      values = imported.map { |id, i| "(#{id}, '#{currency(i)}')" }.join(", ")
      connection.execute(<<~SQL.squish)
        INSERT INTO finance_statements (user_id, filename, currency, sha256, transaction_count, bank_account_id, closing_balance_on, created_at, updated_at)
        SELECT #{uid}, 'synthetic-' || a.id || '-' || to_char(m.month_end, 'YYYY-MM') || '.csv', a.currency,
               encode(sha256(convert_to('perf-' || a.id || '-' || m.month_end, 'UTF8')), 'hex'), 1, a.id, m.month_end::date, now(), now()
        FROM (VALUES #{values}) AS a(id, currency)
        CROSS JOIN (SELECT (date_trunc('month', d) + interval '1 month - 1 day') AS month_end
                    FROM generate_series(date '#{@start.beginning_of_month}', date '#{@today.beginning_of_month << 1}', interval '1 month') d) m
      SQL
    end

    def create_transactions(ids)
      accounts = "ARRAY[#{ids.join(",")}]::bigint[]"
      currencies = "ARRAY[#{ids.each_index.map { |i| "'#{currency(i)}'" }.join(",")}]::text[]"
      categories = "ARRAY[#{CATEGORIES.map { |c| connection.quote(c) }.join(",")}]::text[]"
      connection.execute(<<~SQL.squish)
        INSERT INTO finance_transactions (user_id, bank_account_id, statement_id, booked_on, description, original_description, amount, kind, category,
          entry_origin, deleted_at, bank_posting_status, original_amount, original_currency, created_at, updated_at)
        SELECT #{uid}, r.account_id, s.id, r.booked_on, r.description, r.description, r.amount, r.kind, r.category,
               CASE WHEN s.id IS NULL THEN 'manual' ELSE 'import' END, r.deleted_at, r.posting,
               r.original_amount, r.original_currency, now(), now()
        FROM (
          SELECT (#{accounts})[1 + g % #{ids.size}] AS account_id,
                 (date '#{@start}' + ((g::bigint * 7919) % #{DAYS})::int) AS booked_on,
                 'Synthetic merchant ' || (g % 400) AS description,
                 CASE WHEN g % 20 = 0 THEN 1500 + (g % 900)
                      WHEN g % 20 = 2 THEN 5 + (g % 60)
                      ELSE -(1 + ((g::bigint * 2654435761) % 19900)::numeric / 100) END::numeric(15,2) AS amount,
                 CASE WHEN g % 20 = 0 THEN 'income' WHEN g % 20 = 1 THEN 'transfer' WHEN g % 20 = 2 THEN 'refund' ELSE 'expense' END AS kind,
                 CASE WHEN g % 20 IN (0, 1) THEN 'Uncategorized' ELSE (#{categories})[1 + g % #{CATEGORIES.size}] END AS category,
                 CASE WHEN g % 100 = 99 THEN now() END AS deleted_at,
                 CASE WHEN g % 500 = 7 AND ((g::bigint * 7919) % #{DAYS}) > #{DAYS - 10} THEN 'pending' ELSE 'posted' END AS posting,
                 CASE WHEN g % 50 = 11 AND (#{currencies})[1 + g % #{ids.size}] = 'USD' THEN (10 + g % 300)::numeric END AS original_amount,
                 CASE WHEN g % 50 = 11 AND (#{currencies})[1 + g % #{ids.size}] = 'USD' THEN 'EUR' END AS original_currency
          FROM generate_series(1, #{@transactions}) g
        ) r
        LEFT JOIN finance_statements s ON s.user_id = #{uid} AND s.bank_account_id = r.account_id
          AND s.closing_balance_on = (date_trunc('month', r.booked_on) + interval '1 month - 1 day')::date
      SQL
    end

    # Each statement closes at what the ledger says on its closing date, so reconciliation finds agreement.
    def close_statements
      connection.execute(<<~SQL.squish)
        UPDATE finance_statements s SET closing_balance = sums.total, transaction_count = GREATEST(sums.entries, 1)
        FROM (
          SELECT s2.id, COUNT(t.id) FILTER (WHERE t.statement_id = s2.id) AS entries,
                 COALESCE(SUM(t.amount) FILTER (WHERE t.deleted_at IS NULL AND t.bank_posting_status = 'posted'), 0) AS total
          FROM finance_statements s2
          LEFT JOIN finance_transactions t ON t.bank_account_id = s2.bank_account_id AND t.booked_on <= s2.closing_balance_on
          WHERE s2.user_id = #{uid}
          GROUP BY s2.id
        ) sums
        WHERE s.id = sums.id
      SQL
    end
  end
end
