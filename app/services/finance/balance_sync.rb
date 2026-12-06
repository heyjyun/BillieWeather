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
    # place, so callers do not need to reload it.
    def self.call(user:, profile: nil)
      profile = nil if profile && profile.user_id != user.id
      profile ||= Profile.find_by(user_id: user.id)
      result = summary(user: user, currency: profile&.currency)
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
    def self.summary(user:, as_of: nil, currency: nil)
      statements = Statement.where(user_id: user.id).includes(:bank_account).to_a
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

    def self.reconciliation_evidence(user)
      summary(user: user)[:accounts].select do |row|
        account = row[:account]
        row[:status] == "known" && !account.archived? && (!account.balance_snapshot? || account.opening_balance_on <= row[:as_of]) &&
          (!account.currency || account.currency == row[:statement].currency) && account.balance(as_of: row[:as_of]) != row[:balance]
      end.index_by { |row| row[:account].id }
    end

    def self.observation_date(statement)
      statement.balance_observed_on || statement.closing_balance_on
    end
    private_class_method :observation_date
  end
end
