require "bigdecimal"

module BillieConsistency
  # REFERENCE ORACLE, not an architecture. Recomputes the key figures from the raw rows with one plain SQL
  # statement each and no application calculator: it does not use Finance::Amounts::Sql, AccountFacts,
  # BalanceSync, OverviewData or any scope. A future materialization engine can be compared against it.
  #
  # The rules it restates (from docs/architecture/multi-currency-ledger.md and BankAccount#balance):
  # * a row counts when it is live: deleted_at, superseded_by_id and settled_into_id are all NULL;
  # * a row moves a native balance by its POSTED amount: `amount` when settlement_status = 'not_required' and
  #   bank_posting_status is posted/reversed; otherwise the confirmed settled_amount (0 when none);
  # * a row belongs to the account's currency subledger when COALESCE(settled_currency, source_currency,
  #   statement.currency, account.currency) equals the account's currency (an account without a currency owns all);
  # * a snapshot account (balance_snapshot) counts only rows booked after its opening_balance_on;
  # * a balance is unknown (nil) when balance_pending, or as_of precedes a snapshot's opening_balance_on.
  # Pure SQL over 1M rows takes a few seconds; nothing here is cached.
  class Oracle
    POSTED = <<~SQL.squish.freeze
      (CASE WHEN t.settlement_status = 'not_required'
            THEN (CASE WHEN t.bank_posting_status IN ('posted', 'reversed') THEN t.amount ELSE 0 END)
            ELSE COALESCE(t.settled_amount, 0) END)
    SQL

    def initialize(user)
      @user = user
      @uid = Integer(user.id)
    end

    def connection = ActiveRecord::Base.connection

    # {account_id => BigDecimal | nil} at the end of `as_of` (nil = every row, including future-dated ones).
    def account_balances(as_of: nil)
      cutoff = as_of ? "AND t.booked_on <= #{connection.quote(as_of.to_date)}" : ""
      rows = connection.select_all(<<~SQL.squish).to_a
        WITH t AS (
          SELECT t.*, COALESCE(t.settled_currency, t.source_currency, s.currency, a.currency) AS denomination
          FROM finance_transactions t
          JOIN finance_bank_accounts a ON a.id = t.bank_account_id
          LEFT JOIN finance_statements s ON s.id = t.statement_id
          WHERE t.user_id = #{@uid} AND t.deleted_at IS NULL AND t.superseded_by_id IS NULL AND t.settled_into_id IS NULL
        )
        SELECT a.id, a.opening_balance, a.balance_pending, a.balance_snapshot, a.opening_balance_on,
               COALESCE(SUM(#{POSTED}), 0) AS movement
        FROM finance_bank_accounts a
        LEFT JOIN t ON t.bank_account_id = a.id #{cutoff}
          AND (NOT a.balance_snapshot OR t.booked_on > a.opening_balance_on)
          AND (a.currency IS NULL OR t.denomination = a.currency)
        WHERE a.user_id = #{@uid}
        GROUP BY a.id
        ORDER BY a.id
      SQL
      rows.to_h do |row|
        unknown = row["balance_pending"] || (row["balance_snapshot"] && as_of && row["opening_balance_on"] > as_of.to_date)
        [row["id"], (unknown ? nil : dec(row["opening_balance"]) + dec(row["movement"]))]
      end
    end

    # {currency => Σ of known account balances}, currency = the account's own or the profile's.
    def currency_totals(as_of: nil, include_archived: true)
      balances = account_balances(as_of: as_of)
      fallback = Finance::Profile.where(user_id: @uid).pick(:currency) || "USD"
      Finance::BankAccount.where(user_id: @uid).each_with_object(Hash.new { |h, k| h[k] = BigDecimal(0) }) do |account, totals|
        next if !include_archived && account.archived_at
        value = balances[account.id]
        totals[account.currency || fallback] += value if value
      end.to_h
    end

    # The inputs of a net worth, before any FX conversion: per currency, assets (balances of non-liability
    # accounts) and liabilities (balances of liability accounts), over accounts that are included and not archived.
    def net_worth_inputs(as_of: nil)
      balances = account_balances(as_of: as_of)
      fallback = Finance::Profile.where(user_id: @uid).pick(:currency) || "USD"
      out = Hash.new { |h, k| h[k] = {assets: BigDecimal(0), liabilities: BigDecimal(0), unknown_accounts: 0} }
      Finance::BankAccount.where(user_id: @uid, include_in_net_worth: true, archived_at: nil).each do |account|
        row = out[account.currency || fallback]
        value = balances[account.id]
        if value.nil? then row[:unknown_accounts] += 1
        elsif Finance::Domain.liability?(account.account_type) then row[:liabilities] += value
        else row[:assets] += value
        end
      end
      out.to_h
    end

    # Income and expense per currency over live, included, non-cancelled rows booked in a date range
    # (basis amount: confirmed settlement when there is one, else the recorded amount).
    def flows(from:, to:)
      connection.select_all(<<~SQL.squish).to_a.to_h { |r| [r["denomination"], {income: dec(r["income"]), expense: dec(r["expense"]), entries: r["entries"]}] }
        SELECT COALESCE(t.settled_currency, t.source_currency, s.currency, a.currency) AS denomination,
               COALESCE(SUM(COALESCE(t.settled_amount, t.amount)) FILTER (WHERE t.kind = 'income'), 0) AS income,
               COALESCE(SUM(COALESCE(t.settled_amount, t.amount)) FILTER (WHERE t.kind IN ('expense', 'refund')), 0) AS expense,
               COUNT(*) AS entries
        FROM finance_transactions t
        LEFT JOIN finance_bank_accounts a ON a.id = t.bank_account_id
        LEFT JOIN finance_statements s ON s.id = t.statement_id
        WHERE t.user_id = #{@uid} AND t.deleted_at IS NULL AND t.superseded_by_id IS NULL AND t.settled_into_id IS NULL
          AND NOT t.excluded AND t.bank_posting_status <> 'cancelled' AND t.kind IN ('income', 'expense', 'refund')
          AND t.booked_on BETWEEN #{connection.quote(from.to_date)} AND #{connection.quote(to.to_date)}
        GROUP BY 1 ORDER BY 1
      SQL
    end

    # Row counts by state: the cheapest invariant (nothing lost, nothing duplicated).
    def counts
      row = connection.select_one(<<~SQL.squish)
        SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE deleted_at IS NULL) AS live, COUNT(*) FILTER (WHERE deleted_at IS NOT NULL) AS trashed,
               COUNT(*) FILTER (WHERE deleted_at IS NULL AND bank_posting_status = 'pending') AS pending,
               COALESCE(SUM(amount) FILTER (WHERE deleted_at IS NULL), 0) AS live_amount_sum
        FROM finance_transactions WHERE user_id = #{@uid}
      SQL
      {total: row["total"], live: row["live"], trashed: row["trashed"], pending: row["pending"], live_amount_sum: dec(row["live_amount_sum"]),
       accounts: Finance::BankAccount.where(user_id: @uid).count, statements: Finance::Statement.where(user_id: @uid).count}
    end

    # Statements whose closing balance disagrees with the ledger balance on their closing date:
    # [{statement_id:, account_id:, closing_balance_on:, statement:, ledger:}]. Disagreement is not always a bug:
    # the statement is the bank's figure, the ledger is the person's rows (back-dated manual entries, trashed rows).
    # Uses the account-currency, live, posted rows up to the closing date; snapshot accounts add their opening balance.
    def statement_drift(limit: 10_000)
      statements = Finance::Statement.where(user_id: @uid).where.not(bank_account_id: nil).where.not(closing_balance: nil).where.not(closing_balance_on: nil)
        .order(:id).limit(limit).pluck(:id, :bank_account_id, :closing_balance_on, :closing_balance)
      return [] if statements.empty?
      accounts = Finance::BankAccount.where(user_id: @uid, id: statements.map { |s| s[1] }.uniq).index_by(&:id)
      daily = connection.select_all(<<~SQL.squish).to_a.group_by { |r| r["bank_account_id"] }
        SELECT t.bank_account_id, t.booked_on, SUM(#{POSTED}) AS movement
        FROM finance_transactions t
        JOIN finance_bank_accounts a ON a.id = t.bank_account_id
        LEFT JOIN finance_statements s ON s.id = t.statement_id
        WHERE t.user_id = #{@uid} AND t.deleted_at IS NULL AND t.superseded_by_id IS NULL AND t.settled_into_id IS NULL
          AND (NOT a.balance_snapshot OR t.booked_on > a.opening_balance_on)
          AND (a.currency IS NULL OR COALESCE(t.settled_currency, t.source_currency, s.currency, a.currency) = a.currency)
        GROUP BY t.bank_account_id, t.booked_on
      SQL
      statements.filter_map do |id, account_id, on, closing|
        account = accounts.fetch(account_id)
        ledger = dec(account.opening_balance) + (daily[account_id] || []).sum(BigDecimal(0)) { |r| (r["booked_on"] <= on) ? dec(r["movement"]) : 0 }
        {statement_id: id, account_id: account_id, closing_balance_on: on, statement: dec(closing), ledger: ledger} if ledger != dec(closing)
      end
    end

    # Everything above in one comparable Hash (used by manifests and by the engine's equivalence tests).
    def figures(as_of: nil)
      {balances: account_balances(as_of: as_of), currency_totals: currency_totals(as_of: as_of), net_worth_inputs: net_worth_inputs(as_of: as_of), counts: counts}
    end

    private

    def dec(value) = BigDecimal(value.to_s)
  end
end
