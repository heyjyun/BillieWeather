module Finance
  # Everything the balance readers need from an owner's ledger for one day, from ONE pass over the live
  # entries: per account and denomination, the posted sums up to `today` (whole history and after the
  # account's opening date), the sums around each account's latest statement, the newest entry and
  # adjustment dates, and the entry counts.
  #
  # OverviewData#balances, Fx::Portfolio, Amounts::NativeBalances, BalanceSync.reconciliation_evidence and
  # AccountTableData each used to run their own SUM over the same rows (one per account for statement-based
  # balances), so one page scanned the ledger a dozen times and the count grew with the number of accounts.
  # Give them the same AccountFacts instance and they read from it instead. Nothing is stored: the facts are
  # derived from the authoritative rows on every request, with exactly the filters of the readers they serve
  # (equivalence tests: test/services/finance/account_facts_test.rb).
  #
  # Amount semantics are Amounts::Sql's: POSTED amounts only (pending, unsettled and cancelled rows move
  # nothing), each row in the denomination Amounts::Sql.currency gives it. `currency` of a group is nil when
  # no denomination is recorded anywhere; readers apply their own fallback, as their queries did.
  class AccountFacts
    Group = Struct.new(:account_id, :currency, :entries, :last_on, :last_adjustment_on, :mixed, :to_today, :to_today_after_opening,
      :after_observation, :to_evidence, :to_evidence_after_opening, :native_rows, :native_rows_after_opening, keyword_init: true)

    attr_reader :user, :today, :profile_currency

    # `accounts`: every bank account of the user when the caller has them loaded (any order).
    def initialize(user:, today:, profile_currency:, accounts: nil)
      @user, @today, @profile_currency = user, today, profile_currency
      @accounts = accounts&.select { |account| account.user_id == user.id }
    end

    def accounts
      @accounts ||= BankAccount.where(user_id: @user.id).to_a
    end

    # The user's statements, loaded once and shared by both balance summaries.
    def statements
      @statements ||= begin
        owned = accounts.index_by(&:id)
        Statement.where(user_id: @user.id).to_a.each do |statement|
          statement.association(:bank_account).target = owned[statement.bank_account_id] if statement.bank_account_id
        end
      end
    end

    # BalanceSync.summary(user:) – every statement, whatever its date.
    def summary
      @summary ||= BalanceSync.summary(user: @user, currency: @profile_currency, statements: statements)
    end

    # BalanceSync.summary(user:, as_of: today)[:accounts] by account id – what the overview observes today.
    def observed
      @observed ||= BalanceSync.summary(user: @user, as_of: @today, currency: @profile_currency, statements: statements)[:accounts].index_by { |row| row[:account].id }
    end

    def groups
      @groups ||= load.group_by(&:account_id)
    end

    def for_account(account_id) = groups.fetch(account_id, [])

    # Σ posted up to today of the account's rows denominated in `currency` (rows without any denomination count
    # as the profile currency): OverviewData's `movements`.
    def movement(account_id, currency)
      for_account(account_id).sum(0.to_d) { |g| ((g.currency || @profile_currency) == currency) ? g.to_today : 0 }
    end

    # Σ posted after the account's latest observed statement (see #observed) up to today, in `currency`.
    def after_observation(account_id, currency)
      for_account(account_id).sum(0.to_d) { |g| ((g.currency || @profile_currency) == currency) ? g.after_observation : 0 }
    end

    # Σ posted after the opening date up to today in the account's own currency: BankAccount#balance(as_of: today)
    # minus the opening balance, for a snapshot account.
    def snapshot_movement(account)
      own(account).sum(0.to_d, &:to_today_after_opening)
    end

    # BankAccount#balance(as_of:) on the date of the account's latest known statement (#summary), nil when the
    # balance is unknown: what BalanceSync.ledger_balances returns for the reconciliation pairs.
    # Only for accounts in #evidence_dates (KeyError otherwise: there is no date to take the balance on).
    def evidence_balance(account)
      as_of = evidence_dates.fetch(account.id)
      return if account.balance_pending? || (account.balance_snapshot? && as_of && account.opening_balance_on > as_of)
      account.opening_balance + own(account).sum(0.to_d) { |g| account.balance_snapshot? ? g.to_evidence_after_opening : g.to_evidence }
    end

    # {account_id => date} of the latest known statement of each account in #summary.
    def evidence_dates
      @evidence_dates ||= summary[:accounts].select { |row| row[:status] == "known" && row[:as_of] }.to_h { |row| [row[:account].id, row[:as_of]] }
    end

    # Accounts holding a statement entry in another currency than their own.
    def mixed_account_ids
      @mixed_account_ids ||= groups.select { |_, rows| rows.any?(&:mixed) }.keys
    end

    # {[account_id, currency] => Σ posted up to today} for every currency line a confirmed posting opened:
    # Amounts::NativeBalances#posted_sums for as_of = today.
    def native_sums
      @native_sums ||= begin
        by_id = accounts.index_by(&:id)
        groups.each_with_object({}) do |(account_id, rows), out|
          account = by_id[account_id]
          next unless account
          rows.each do |g|
            whole = !account.balance_snapshot? || (g.currency && account.currency && g.currency != account.currency)
            count, sum = whole ? [g.native_rows, g.to_today] : [g.native_rows_after_opening, g.to_today_after_opening]
            out[[account_id, g.currency]] = sum if count.positive?
          end
        end
      end
    end

    def entry_count(account_id) = for_account(account_id).sum(&:entries)

    def last_entry_on(account_id) = for_account(account_id).filter_map(&:last_on).max

    def last_adjustment_on(account_id) = for_account(account_id).filter_map(&:last_adjustment_on).max

    private

    # Groups in the account's own currency; an account without a currency owns every row (the readers' filter
    # "account currency IS NULL OR row currency = account currency").
    def own(account)
      rows = for_account(account.id)
      account.currency ? rows.select { |g| g.currency == account.currency } : rows
    end

    def cutoffs
      ids = (observed.keys | evidence_dates.keys).sort
      ids.map { |id| [id, observed[id]&.dig(:as_of), evidence_dates[id]] }.reject { |_, observation, evidence| observation.nil? && evidence.nil? }
    end

    public

    # The one statement behind every figure here. Public so a page can send it together with its other
    # reads (BillieQueryPipeline); #load then finds the result in the query cache.
    # With the materialization engine on, it is the statement over the monthly facts (same rows, see
    # Materialization::AccountGroups); #load falls back to the whole-ledger statement when the facts are not fresh.
    def sql
      @sql ||= materialized? ? materialized_groups.sql : build_sql
    end

    private

    def build_sql
      connection = Transaction.connection
      date = ->(value) { value ? "#{connection.quote(value.iso8601)}::date" : "NULL::date" }
      values = cutoffs.map { |id, observation, evidence| "(#{Integer(id)}::bigint, #{date.call(observation)}, #{date.call(evidence)})" }
      values = ["(NULL::bigint, NULL::date, NULL::date)"] if values.empty?
      today = date.call(@today)
      posted = Amounts::Sql::POSTED_AMOUNT
      confirmed = "((t.settlement_status = 'not_required' AND t.bank_posting_status IN ('posted','reversed')) OR t.settled_amount IS NOT NULL)"
      sql = <<~SQL.squish
        SELECT t.bank_account_id AS account_id, #{Amounts::Sql.currency} AS currency,
          COUNT(*) AS entries, MAX(t.booked_on) AS last_on,
          MAX(t.booked_on) FILTER (WHERE t.kind = 'adjustment' AND t.booked_on <= #{today}) AS last_adjustment_on,
          COALESCE(bool_or(finance_statements.id IS NOT NULL AND finance_statements.currency <> COALESCE(finance_bank_accounts.currency, #{connection.quote(@profile_currency)})), FALSE) AS mixed,
          SUM(#{posted}) FILTER (WHERE t.booked_on <= #{today}) AS to_today,
          SUM(#{posted}) FILTER (WHERE t.booked_on <= #{today} AND t.booked_on > finance_bank_accounts.opening_balance_on) AS to_today_after_opening,
          SUM(#{posted}) FILTER (WHERE t.booked_on <= #{today} AND t.booked_on > cutoffs.observed_on) AS after_observation,
          SUM(#{posted}) FILTER (WHERE t.booked_on <= cutoffs.evidence_on) AS to_evidence,
          SUM(#{posted}) FILTER (WHERE t.booked_on <= cutoffs.evidence_on AND t.booked_on > finance_bank_accounts.opening_balance_on) AS to_evidence_after_opening,
          COUNT(*) FILTER (WHERE #{confirmed} AND t.booked_on <= #{today}) AS native_rows,
          COUNT(*) FILTER (WHERE #{confirmed} AND t.booked_on <= #{today} AND t.booked_on > finance_bank_accounts.opening_balance_on) AS native_rows_after_opening
        FROM finance_transactions t
        INNER JOIN finance_bank_accounts ON finance_bank_accounts.id = t.bank_account_id
        LEFT OUTER JOIN finance_statements ON finance_statements.id = t.statement_id
        LEFT OUTER JOIN (VALUES #{values.join(", ")}) AS cutoffs(account_id, observed_on, evidence_on) ON cutoffs.account_id = t.bank_account_id
        WHERE t.user_id = #{Integer(@user.id)} AND t.deleted_at IS NULL AND t.superseded_by_id IS NULL AND t.settled_into_id IS NULL
        GROUP BY t.bank_account_id, #{Amounts::Sql.currency}
      SQL
      sql.gsub("finance_transactions.", "t.")
    end

    def materialized? = Materialization.mode == "on" && Materialization.signal?

    def materialized_groups
      @materialized_groups ||= Materialization::AccountGroups.new(user_id: @user.id, today: @today, profile_currency: @profile_currency, cutoffs: cutoffs)
    end

    def live_sql
      @live_sql ||= build_sql
    end

    def load
      rows = Materialization.serve(@user.id, reader: "account_facts",
        live: -> { Transaction.connection.select_all(live_sql, "Finance::AccountFacts").to_a },
        materialized: -> { materialized_groups.call },
        same: ->(live, facts) { self.class.comparable(live) == self.class.comparable(facts) })
      rows.map do |row|
        Group.new(account_id: row["account_id"], currency: row["currency"], entries: row["entries"], last_on: to_date(row["last_on"]),
          last_adjustment_on: to_date(row["last_adjustment_on"]), mixed: row["mixed"],
          to_today: decimal(row["to_today"]), to_today_after_opening: decimal(row["to_today_after_opening"]),
          after_observation: decimal(row["after_observation"]), to_evidence: decimal(row["to_evidence"]),
          to_evidence_after_opening: decimal(row["to_evidence_after_opening"]),
          native_rows: row["native_rows"], native_rows_after_opening: row["native_rows_after_opening"])
      end
    end

    def decimal(value) = value.nil? ? 0.to_d : value.to_d

    public

    # Rows of either statement in one comparable form (order, NULL sums and numeric scale do not matter).
    def self.comparable(rows)
      rows.map do |row|
        [row["account_id"], row["currency"], row["entries"].to_i, row["last_on"]&.to_s, row["last_adjustment_on"]&.to_s, row["mixed"] == true,
          *%w[to_today to_today_after_opening after_observation to_evidence to_evidence_after_opening].map { |key| row[key].nil? ? 0.to_d : row[key].to_d },
          row["native_rows"].to_i, row["native_rows_after_opening"].to_i]
      end.sort_by { |values| [values[0], values[1].to_s] }
    end

    private

    def to_date(value) = value.is_a?(String) ? Date.iso8601(value) : value
  end
end
