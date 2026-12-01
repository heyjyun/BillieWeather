module Finance
  # Rows and per-currency positions for the shared Accounts & Assets table
  # (clients/universal/src/accounts). Read-only. Balances and positions come from OverviewData, so
  # this page and the dashboard always agree. Amounts are integer cents in each account's currency.
  #
  # Balance dates are only ever real ones: a confirmed opening balance, the latest balance
  # adjustment, or the latest dated statement when it supplies or matches the balance. A record's
  # updated_at is never used as a balance date.
  class AccountTableData
    def initialize(user:, profile:, today:)
      @user, @profile, @today = user, profile, today
      @accounts = user.finance_bank_accounts.ordered.to_a
    end

    def currencies
      ([@profile.currency] + @accounts.map { |a| currency_of(a) }).uniq
    end

    def positions
      currencies.map { |code| {currency: code, position: overview(code).position} }
    end

    def rows
      amounts = currencies.flat_map { |code| overview(code).balances }.index_by { |row| row[:account].id }
      live = @user.finance_transactions.live
      last_entry = live.group(:bank_account_id).maximum(:booked_on)
      last_adjustment = live.where(kind: "adjustment", booked_on: ..@today).group(:bank_account_id).maximum(:booked_on)
      used = live.distinct.pluck(:bank_account_id).to_set | @user.finance_statements.distinct.pluck(:bank_account_id) |
        @user.finance_receipts.where.not(bank_account_id: nil).distinct.pluck(:bank_account_id)
      differs = BalanceSync.reconciliation_evidence(@user)
      statements = (@accounts.any? { |a| a.account_type.in?(%w[checking savings]) }) ? BalanceSync.summary(user: @user)[:accounts].index_by { |row| row[:account].id } : {}

      prefs = Fx::Preferences.new(@user).read
      valuation = Fx::Valuation.new(snapshot: Fx::Store.new.latest(on: @today), on: @today)
      @accounts.map do |account|
        row = amounts[account.id] || {}
        amount = row[:amount]
        candidates = []
        if !account.balance_pending? && account.opening_balance_on && account.opening_balance_on <= @today
          candidates << [account.opening_balance_on, (account.balance_snapshot? || account.manual?) ? "manual" : "statement"]
        end
        candidates << [last_adjustment[account.id], "manual"] if last_adjustment[account.id]
        if (observation = row[:observation])
          candidates << [observation[:as_of], "statement"]
        elsif statement_matches?(account, statements[account.id])
          candidates << [statements[account.id][:as_of], "statement"]
        end
        confirmed_on, confirmed_by = candidates.max_by { |date, by| [date, (by == "manual") ? 1 : 0] }
        {
          id: account.id.to_s, name: account.display_name, institution: account.bank_name.presence, last4: account.last4.presence,
          type: account.display_type, liability: account.liability?, currency: currency_of(account),
          # A legacy account with no stated currency stays unconverted until its owner names one (Fx policy).
          equivalent: (valuation.convert(amount: amount, from: account.currency, to: prefs[:base_currency]) if account.currency.present? && account.currency != prefs[:base_currency] && !amount.nil?),
          balance: (cents(amount) unless amount.nil?), archived: account.archived?, includeInNetWorth: account.include_in_net_worth,
          origin: account.manual? ? "manual" : "imported", confirmedOn: confirmed_on&.iso8601, confirmedBy: confirmed_by,
          lastEntryOn: last_entry[account.id]&.iso8601, statementDiffers: differs.key?(account.id),
          creditLimit: (cents(account.credit_limit) if account.credit_limit), sortOrder: account.sort_order, canDelete: !used.include?(account.id)
        }
      end
    end

    # "Cash on hand" entered on the profile (physical cash, on no statement). Net worth and liquid assets
    # already count it (Fx::Portfolio); listing it with the cash accounts keeps every cash amount in one
    # place. Read-only here; it is edited through the profile.
    def cash_on_hand_row(label)
      return unless @profile.cash_on_hand_on.present? || @profile.cash_on_hand.to_d.positive?
      {id: "cash-on-hand", name: label, institution: nil, last4: nil, type: "cash", liability: false, currency: @profile.currency, equivalent: nil,
       balance: cents(@profile.cash_on_hand.to_d), archived: false, includeInNetWorth: true, origin: "manual", confirmedOn: @profile.cash_on_hand_on&.iso8601,
       confirmedBy: (@profile.cash_on_hand_on ? "manual" : nil), lastEntryOn: nil, statementDiffers: false, creditLimit: nil, sortOrder: 1_000_000, canDelete: false, readonly: true}
    end

    # One consolidated position in the person's base currency, from the central FX service. Known
    # balances only; unknown balances and balances without a rate are counted, never treated as 0.
    def consolidated
      prefs = Fx::Preferences.new(@user).read
      base = prefs[:base_currency]
      result = Fx::Portfolio.new(user: @user, on: @today).value(to: base)
      rows = Array(result[:rows])
      # Imported accounts whose currency was never identified stay out of the totals until their owner names one (Fx policy).
      undenominated = rows.count { |r| r[:converted_amount].nil? && r[:original_currency].blank? }
      unknown = rows.count { |r| r[:converted_amount].nil? && r[:original_currency].present? && Array(r[:warnings]).include?("missing_amount") }
      unconverted = rows.count { |r| r[:converted_amount].nil? } - unknown - undenominated
      # Nothing valued at all is unknown ("—"), never a total of 0.
      totals = rows.any? { |r| r[:converted_amount] } ? (result[:known_totals] || {}) : {}
      liquid_missing = result[:liquid_balances_missing].to_i
      {currency: base, net: totals[:net_worth], financial: totals[:assets], liabilities: totals[:liabilities], liquid: (result[:available_funds] || result[:available_known_funds] if totals.any?),
       complete: result[:complete] && liquid_missing.zero?, unknown: unknown, unconverted: unconverted, needsCurrency: undenominated,
       override: (@profile.manual_balance? if @profile.respond_to?(:manual_balance?)) || false,
       ratesAsOf: result[:effective_on]}
    rescue ArgumentError
      nil
    end

    # The five latest live entries of each account, for the account drawer.
    def recent(limit: 5)
      ranked = @user.finance_transactions.live.where.not(bank_account_id: nil)
        .select("finance_transactions.*, ROW_NUMBER() OVER (PARTITION BY bank_account_id ORDER BY booked_on DESC, id DESC) AS position")
      by_id = @accounts.index_by(&:id)
      Transaction.from(ranked, :finance_transactions).where("position <= ?", limit).order(:bank_account_id, booked_on: :desc, id: :desc).each_with_object({}) do |entry, out|
        account = by_id[entry.bank_account_id]
        next unless account
        (out[account.id.to_s] ||= []) << {date: entry.booked_on.iso8601, description: entry.description.to_s.first(80), amount: cents(entry.amount), currency: currency_of(account)}
      end
    end

    private

    def currency_of(account) = account.currency.presence || @profile.currency

    def overview(code)
      (@overviews ||= {})[code] ||= OverviewData.new(user: @user, profile: @profile, accounts: @accounts, account: nil, currency: code, period: nil, today: @today)
    end

    # The latest dated cash statement equals what the ledger says on that day.
    def statement_matches?(account, row)
      return false unless row && row[:status] == "known" && row[:as_of] <= @today && !account.balance_pending?
      return false if account.balance_snapshot? && account.opening_balance_on > row[:as_of]
      return false if account.currency.present? && account.currency != row[:statement].currency
      account.balance(as_of: row[:as_of]) == row[:balance]
    end

    def cents(amount) = (amount.to_d * 100).round.to_i
  end
end
