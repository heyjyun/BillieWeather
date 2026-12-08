require "bigdecimal"

module Finance
  # Only the newest dated observation from each identified cash account contributes.
  class BalanceSync
    def self.statement_balance_available?(user)
      summary(user: user)[:total].present?
    end

    # Keeps the profile's statement-derived cash balance equal to the summary and returns the summary.
    #
    # Page reads call this on every finance request, so the common case (nothing to write) takes no
    # lock: the summary is computed from committed rows and compared with the profile. Only when the
    # stored balance differs is the user row locked, the summary recomputed under the lock and the
    # profile written, so concurrent writers (imports, statement edits) stay serialized exactly as
    # before. `profile` (optional) is the caller's Finance::Profile for this user, loaded in the current
    # request (it decides whether a write is needed, so it must not be a stale copy); it is updated in
    # place, so callers do not need to reload it. `accounts` (optional) is every bank account of this
    # user, already loaded by the caller (finance pages load them anyway); the unlocked read uses them
    # instead of loading the statements' accounts again. The locked recomputation always reads fresh.
    def self.call(user:, profile: nil, accounts: nil)
      profile = nil if profile && profile.user_id != user.id
      profile ||= Profile.find_by(user_id: user.id)
      result = summary(user: user, currency: profile&.currency, accounts: accounts)
      return result unless profile && pending_write?(profile, result)
      User.find(user.id).with_lock do
        profile.reload
        result = summary(user: user, currency: profile.currency)
        apply!(profile, result)
        result
      end
    end

    def self.pending_write?(profile, result)
      return false if profile.balance_source == "manual"
      if result[:total]
        profile.balance_source != "statement" || profile.current_balance != result[:total] || profile.balance_as_of != result[:as_of_start]
      else
        profile.balance_source == "statement"
      end
    end
    private_class_method :pending_write?

    def self.apply!(profile, result)
      return if profile.balance_source == "manual"
      if result[:total]
        profile.assign_attributes(current_balance: result[:total], balance_source: "statement", balance_as_of: result[:as_of_start])
        profile.save! if profile.changed?
      elsif profile.balance_source == "statement"
        profile.update!(current_balance: 0, balance_source: nil, balance_as_of: nil)
      end
    end
    private_class_method :apply!

    # `currency` is the profile's base currency when the caller already has it (saves a query).
    # `accounts` is all of the user's bank accounts when the caller has them loaded (saves a query); a
    # statement whose account is not among them is treated like one whose account is not the user's.
    # `statements` is every statement of this user with its bank account already attached (AccountFacts#statements).
    def self.summary(user:, as_of: nil, currency: nil, accounts: nil, statements: nil)
      statements = if statements
        statements.dup
      elsif accounts
        owned = accounts.select { |account| account.user_id == user.id }.index_by(&:id)
        Statement.where(user_id: user.id).to_a.each do |statement|
          statement.association(:bank_account).target = owned[statement.bank_account_id] if statement.bank_account_id
        end
      else
        Statement.where(user_id: user.id).includes(:bank_account).to_a
      end
      statements.select! { |s| (date = observation_date(s)) && date <= as_of && (!s.closing_balance_on || s.closing_balance_on <= as_of) } if as_of
      groups = statements.select(&:bank_account_id).group_by(&:bank_account_id)
      today = user.finance_today
      accounts = groups.values.map do |history|
        account = history.first.bank_account
        next unless account && account.user_id == user.id
        undated = history.select { |statement| observation_date(statement).nil? }
        latest = (undated.presence || history).max_by do |statement|
          [observation_date(statement) || Date.new(2101, 1, 1), statement.created_at, statement.id]
        end
        date = observation_date(latest)
        status = if account.kind == "credit"
          "excluded_credit"
        elsif account.kind != "cash"
          "unknown_kind"
        elsif date.nil?
          "missing_date"
        elsif date > today
          "future_date"
        elsif latest.closing_balance.nil? || latest.closing_balance_on.nil? || latest.closing_balance_on < date
          "missing_balance"
        else
          "known"
        end
        {account: account, statement: latest, balance: (latest.closing_balance if status == "known"),
         # Credit accounts: the balance as printed on the latest statement, read as the amount owed.
         credit_balance: (latest.closing_balance if status == "excluded_credit"),
         as_of: latest.closing_balance_on || date, status: status}
      end.compact.sort_by { |row| row[:account].display_name.downcase }
      known = accounts.select { |row| row[:status] == "known" }
      unassigned = statements.reject(&:bank_account_id).sort_by { |statement| [statement.created_at, statement.id] }.reverse
      # This writes an original profile cash balance. Only amounts in that denomination belong here.
      currency ||= Profile.where(user_id: user.id).pick(:currency) || "USD"
      same_currency = known.all? { |row| row[:statement].currency == currency }
      known = known.select { |row| row[:statement].currency == currency }
      dates = known.map { |row| row[:as_of] }
      owed = accounts.select { |row| row[:status] == "excluded_credit" && row[:credit_balance] && row[:statement].currency == currency }
      {
        accounts: accounts,
        unassigned_statements: unassigned,
        total: (known.sum(BigDecimal(0)) { |row| row[:balance] } if known.any?),
        credit_total: (owed.sum(BigDecimal(0)) { |row| row[:credit_balance] } if owed.any?),
        credit_count: owed.size,
        complete: same_currency && known.any? && unassigned.empty? && accounts.all? { |row| row[:status].in?(%w[known excluded_credit]) },
        as_of_start: dates.min,
        as_of_end: dates.max
      }
    end

    # `summary` is this user's summary when the caller already computed it (saves its queries).
    # `facts` (optional AccountFacts of this user) supplies the summary and the ledger balances from its one pass.
    def self.reconciliation_evidence(user, summary: nil, facts: nil)
      rows = (facts&.summary || summary || self.summary(user: user))[:accounts].select do |row|
        account = row[:account]
        row[:status] == "known" && !account.archived? && (!account.balance_snapshot? || account.opening_balance_on <= row[:as_of]) &&
          (!account.currency || account.currency == row[:statement].currency)
      end
      ledger = facts ? rows.to_h { |row| [row[:account].id, facts.evidence_balance(row[:account])] } : ledger_balances(rows.map { |row| [row[:account], row[:as_of]] })
      rows.select { |row| ledger[row[:account].id] != row[:balance] }.index_by { |row| row[:account].id }
    end

    # BankAccount#balance(as_of:) for several accounts, each at its own date, from one grouped query
    # (daily sums under the same filters as #balance, added up to each account's date) instead of one
    # SUM per account.
    def self.ledger_balances(pairs)
      return {} if pairs.empty?
      dates = pairs.map(&:last)
      scope = Transaction.live.left_outer_joins(:statement, :bank_account).where(bank_account_id: pairs.map { |account, _| account.id })
        .where("NOT finance_bank_accounts.balance_snapshot OR booked_on > finance_bank_accounts.opening_balance_on")
        .where("finance_bank_accounts.currency IS NULL OR #{Amounts::Sql.currency} = finance_bank_accounts.currency")
      scope = scope.where("booked_on <= ?", dates.max) if dates.none?(&:nil?)
      # Each account adds up its own days only (every account over every account's days was accounts x days).
      daily = scope.group(:bank_account_id, :booked_on).sum(Amounts::Sql.posted_amount).group_by { |(id, _), _| id }
      pairs.to_h do |account, as_of|
        unknown = account.balance_pending? || (account.balance_snapshot? && as_of && account.opening_balance_on > as_of)
        value = (account.opening_balance + daily.fetch(account.id, []).sum { |(_, on), amount| (as_of.nil? || on <= as_of) ? amount : 0 } unless unknown)
        [account.id, value]
      end
    end

    def self.observation_date(statement)
      statement.balance_observed_on || statement.closing_balance_on
    end
    private_class_method :observation_date
  end
end
