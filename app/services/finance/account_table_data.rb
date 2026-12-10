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

    # Balances, dates, counts and the statement comparison all read the same AccountFacts (one pass over the
    # ledger); only what the ledger does not hold (receipts, pockets, preferences) is queried separately.
    def rows
      amounts = currencies.flat_map { |code| overview(code).balances }.index_by { |row| row[:account].id }
      used = @accounts.select { |a| facts.entry_count(a.id).positive? }.map(&:id).to_set | facts.statements.filter_map(&:bank_account_id) |
        self.class.receipt_accounts(@user).pluck(:bank_account_id)
      summary = facts.summary
      differs = BalanceSync.reconciliation_evidence(@user, facts: facts)
      statements = (@accounts.any? { |a| a.account_type.in?(%w[checking savings]) }) ? summary[:accounts].index_by { |row| row[:account].id } : {}
      # Each account's ledger balance on its latest statement's date.
      ledger = @accounts.select { |a| statements[a.id]&.dig(:status) == "known" }.to_h { |a| [a.id, facts.evidence_balance(a)] }

      valuation = Fx::Valuation.new(snapshot: sheet, on: @today)
      # Currency subledgers (multi-currency-ledger.md §7): one batch for every account, never per row.
      natives = native_balances.by_account
      modes = AccountDisplayPreference.modes_for(@user, @accounts.map(&:id))
      @accounts.map do |account|
        row = amounts[account.id] || {}
        amount = row[:amount]
        candidates = []
        if !account.balance_pending? && account.opening_balance_on && account.opening_balance_on <= @today
          candidates << [account.opening_balance_on, (account.balance_snapshot? || account.manual?) ? "manual" : "statement"]
        end
        last_adjustment = facts.last_adjustment_on(account.id)
        candidates << [last_adjustment, "manual"] if last_adjustment
        if (observation = row[:observation])
          candidates << [observation[:as_of], "statement"]
        elsif statement_matches?(account, statements[account.id], ledger)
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
          lastEntryOn: facts.last_entry_on(account.id)&.iso8601, statementDiffers: differs.key?(account.id),
          creditLimit: (cents(account.credit_limit) if account.credit_limit), sortOrder: account.sort_order, canDelete: !used.include?(account.id),
          currencies: currency_rows(natives.fetch(account.id, [])), currency_display: modes.fetch(account.id, AccountDisplayPreference::DEFAULT),
          consolidated: consolidate(natives.fetch(account.id, []), prefs[:base_currency], valuation)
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
      base = prefs[:base_currency]
      result = Fx::Portfolio.new(user: @user, on: @today, facts: facts, natives: native_balances).value(to: base, snapshot: sheet)
      rows = Array(result[:rows])
      # Imported accounts whose currency was never identified stay out of the totals until their owner names one (Fx policy).
      undenominated = rows.count { |r| r[:converted_amount].nil? && r[:original_currency].blank? }
      unknown = rows.count { |r| r[:converted_amount].nil? && r[:original_currency].present? && Array(r[:warnings]).include?("missing_amount") }
      unconverted = rows.count { |r| r[:converted_amount].nil? } - unknown - undenominated
      # Nothing valued at all is unknown ("—"), never a total of 0.
      totals = (rows.any? { |r| r[:converted_amount] }) ? (result[:known_totals] || {}) : {}
      liquid_missing = result[:liquid_balances_missing].to_i
      # Crypto holdings carry no ledger balance (their account's own posted balance is always 0), so they
      # are added on top here the same way Finance::FixedAssets::Portfolio's addition is added elsewhere
      # (net_worth_query.rb, the net worth summary partial) — never silently left out of "financial"/"net"
      # just because every other account happens to have no known balance.
      crypto = MarketData::Portfolio.for(@user, currency: base)
      crypto_addition = crypto.held? ? crypto.net_worth_addition : nil
      crypto_known = crypto_addition && crypto_addition[:currency] == base
      net = totals[:net_worth]
      net = (BigDecimal(net || "0") + crypto_addition[:amount]).to_s("F") if crypto_known
      financial = totals[:assets]
      financial = (BigDecimal(financial || "0") + crypto_addition[:amount]).to_s("F") if crypto_known
      {currency: base, net: net, financial: financial, liabilities: totals[:liabilities], liquid: (result[:available_funds] || result[:available_known_funds] if totals.any?),
       complete: result[:complete] && liquid_missing.zero? && crypto_addition.to_h[:unknown].to_i.zero?,
       unknown: unknown + crypto_addition.to_h[:unknown].to_i, unconverted: unconverted, needsCurrency: undenominated,
       override: (@profile.manual_balance? if @profile.respond_to?(:manual_balance?)) || false,
       ratesAsOf: result[:effective_on]}
    rescue ArgumentError
      nil
    end

    RECENT = 5

    # The reads of this page that depend on nothing but the person, for the controller to send in one round
    # trip with the page shell (BillieQueryPipeline). Each is the relation its reader below, or the view, runs;
    # test/performance/query_budget_test.rb fails when one of them stops matching.
    def self.independent_queries(user, today:)
      [user.finance_bank_accounts.ordered, Book.where(user: user, default_book: true).limit(1), Fx::Store.new.latest_scope(on: today).limit(1),
        CryptoHolding.where(user_id: user.id), receipt_accounts(user).select(:bank_account_id), recent_scope(user, RECENT),
        user.finance_user_institutions.order(:name).select(:name), user.finance_account_categories.visible.ordered, user.finance_tags.order(:name),
        Ai::Preference.where(user_id: user.id).limit(1),
        # `finance_account_categories.exists?` in AccountsController#index, as the statement exists? builds.
        user.finance_account_categories.select("1 AS one").limit(1)]
    end

    # The loan accounts the page links to the financing engine.
    def self.loans(user) = user.finance_bank_accounts.active.where(account_type: "loan").order(:name)

    def self.receipt_accounts(user) = user.finance_receipts.where.not(bank_account_id: nil).distinct

    # The person's `limit` latest live entries of each of their accounts, by account then newest first. One
    # index probe per account (bank_account_id, booked_on) instead of ranking every entry of the ledger.
    def self.recent_scope(user, limit)
      # The statement's currency rides along for the entry's denomination (Amounts::Sql.currency); one PK probe per entry.
      latest = user.finance_transactions.live.left_joins(:statement).where("finance_transactions.bank_account_id = accounts.id")
        .select("finance_transactions.*, finance_statements.currency AS statement_currency").order(booked_on: :desc, id: :desc).limit(Integer(limit))
      Transaction.from("finance_bank_accounts accounts CROSS JOIN LATERAL (#{latest.to_sql}) finance_transactions")
        .where("accounts.user_id = ?", user.id).order(:bank_account_id, booked_on: :desc, id: :desc)
    end

    # The five latest live entries of each account, for the account drawer.
    def recent(limit: RECENT)
      by_id = @accounts.index_by(&:id)
      self.class.recent_scope(@user, limit).each_with_object({}) do |entry, out|
        account = by_id[entry.bank_account_id]
        next unless account
        # Amounts::Sql BASIS (PWA-029): the settled amount when there is one, else the recorded amount, in the currency
        # it is denominated in, never the recorded figure relabelled with the account's currency.
        currency = entry.settled_currency.presence || entry.source_currency.presence || entry.read_attribute(:statement_currency).presence || currency_of(account)
        (out[account.id.to_s] ||= []) << {date: entry.booked_on.iso8601, description: entry.description.to_s.first(80),
                                          amount: cents(entry.settled_amount || entry.amount), currency: currency}
      end
    end

    private

    def currency_of(account) = account.currency.presence || @profile.currency

    # The first reader also sends the reads that need the account list (the ledger pass, pockets, currency
    # ledgers, display preferences) in one round trip; their readers then find them in the query cache.
    def facts
      @facts ||= AccountFacts.new(user: @user, today: @today, profile_currency: @profile.currency, accounts: @accounts).tap do |facts|
        ids = @accounts.map(&:id)
        BillieQueryPipeline.warm(BillieQueryPipeline.sql(facts.sql, "Finance::AccountFacts"),
          Fx::Portfolio::Pocket.where(bank_account_id: ids, observed_on: ..@today).select("DISTINCT ON (bank_account_id, currency) *").order(:bank_account_id, :currency, observed_on: :desc),
          AccountCurrencyLedger.where(bank_account_id: ids, status: "active").select(:bank_account_id, :currency_code),
          AccountDisplayPreference.where(user_id: @user.id, bank_account_id: ids).select(:bank_account_id, :currency_display_mode))
      end
    end

    # Every account's currency subledgers, read once for the rows and for the header's net worth.
    def native_balances
      @native_balances ||= Amounts::NativeBalances.new(user: @user, as_of: @today, account_ids: @accounts.map(&:id), facts: facts, accounts: @accounts)
    end

    def prefs
      @prefs ||= Fx::Preferences.new(@user).read
    end

    # Today's rate sheet, read once for the rows and the consolidated position.
    def sheet
      return @sheet if defined?(@sheet)
      @sheet = Fx::Store.new.latest(on: @today)
    end

    # [{currency:, native_balance:, primary:, observed_on:}], primary first. native_balance is a ledger-signed
    # decimal string in the currency's own precision, or nil when it is not known (never "0").
    def currency_rows(natives)
      natives.map do |n|
        {currency: n.currency, native_balance: (native_text(n.amount, n.currency) unless n.amount.nil?), primary: n.primary, observed_on: n.observed_on&.iso8601}
      end
    end

    # The account's subledgers valued in the display currency with the existing market valuation. Derived and
    # presentation only. `amount` is nil when any balance is unknown or has no rate (shown as a dash, never 0);
    # `market` says a conversion was applied (shown with "≈").
    def consolidate(natives, to, valuation)
      return {amount: nil, currency: to, complete: false, market: false} if natives.empty? || to.blank?
      total = 0.to_r
      complete = true
      market = false
      natives.each do |n|
        if n.amount.nil?
          complete = false
        elsif n.currency == to
          total += Fx::Registry.decimal(n.amount)
        else
          converted = valuation.convert(amount: native_text(n.amount, n.currency), from: n.currency, to: to)[:converted_amount]
          if converted
            market = true
            total += Fx::Registry.decimal(converted)
          else
            complete = false
          end
        end
      end
      {amount: (Fx::Registry.fixed(total, Fx::Registry::UNITS.fetch(to, 2)) if complete), currency: to, complete: complete, market: market}
    rescue ArgumentError
      {amount: nil, currency: to, complete: false, market: false}
    end

    def native_text(amount, currency) = Fx::Registry.fixed(Fx::Registry.decimal(amount.to_d), Fx::Registry::UNITS.fetch(currency, 2))

    def overview(code)
      (@overviews ||= {})[code] ||= OverviewData.new(user: @user, profile: @profile, accounts: @accounts, account: nil, currency: code, period: nil, today: @today, facts: facts)
    end

    # The latest dated cash statement equals what the ledger says on that day.
    def statement_matches?(account, row, ledger)
      return false unless row && row[:status] == "known" && row[:as_of] <= @today && !account.balance_pending?
      return false if account.balance_snapshot? && account.opening_balance_on > row[:as_of]
      return false if account.currency.present? && account.currency != row[:statement].currency
      ledger.key?(account.id) && ledger[account.id] == row[:balance]
    end

    def cents(amount) = (amount.to_d * 100).round.to_i
  end
end
