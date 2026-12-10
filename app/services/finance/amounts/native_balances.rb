module Finance
  module Amounts
    # Native-currency balance of every currency subledger of an owner's accounts (multi-currency-ledger.md §4).
    #
    # * primary currency: opening balance (+ snapshot semantics) + Σ POSTED rows denominated in it;
    # * other currencies: the latest dated observation on/before `as_of` (if any) + Σ POSTED rows in that
    #   currency that posted (settlement date, else booking date) after the observation date.
    # Pending entries never move a native balance; `pending` lists their estimates separately.
    # Unknown balances (balance_pending accounts, snapshots after `as_of`) are nil, never zero.
    class NativeBalances
      Row = Struct.new(:account_id, :currency, :amount, :primary, :observed_on, keyword_init: true)
      POSTING_DAY = "COALESCE(posting_parts.settlement_date, finance_transactions.settled_on, finance_transactions.booked_on)"
      POSTING_AMOUNT = Arel.sql("COALESCE(posting_parts.settled_amount, #{Sql::POSTED_AMOUNT})")

      # `facts` (optional): the AccountFacts of this user for `as_of`; the posted sums then come from its pass.
      # `accounts` (optional): the accounts named by `account_ids`, already loaded by the caller.
      def initialize(user:, as_of: nil, account_ids: nil, facts: nil, accounts: nil)
        @user, @as_of, @account_ids = user, as_of, account_ids
        @accounts = accounts.select { |a| a.user_id == user.id && (account_ids.nil? || account_ids.include?(a.id)) }.sort_by { |a| [a.sort_order, a.id] } if accounts
        @facts = facts if facts && as_of == user.finance_today && facts.today == as_of && facts.user.id == user.id
      end

      def accounts
        @accounts ||= begin
          scope = BankAccount.where(user_id: @user.id)
          scope = scope.where(id: @account_ids) if @account_ids
          scope.ordered.to_a
        end
      end

      # {account_id => [Row, ...]} primary first, then other currencies alphabetically.
      def by_account
        @by_account ||= begin
          sums = posted_sums
          pockets = latest_pockets
          after_pocket = pocket_tail_sums(pockets)
          ledgers = AccountCurrencyLedger.where(bank_account_id: accounts.map(&:id), status: "active").pluck(:bank_account_id, :currency_code)
            .group_by(&:first).transform_values { |v| v.map(&:last) }
          accounts.to_h do |a|
            primary = a.currency
            rows = []
            if primary
              rows << Row.new(account_id: a.id, currency: primary, primary: true, amount: primary_amount(a, sums.fetch([a.id, primary], 0)))
            end
            others = (sums.keys.select { |id, _| id == a.id }.map(&:last) + pockets.keys.select { |id, _| id == a.id }.map(&:last) +
              ledgers.fetch(a.id, [])).uniq.compact - [primary]
            others.sort.each do |code|
              pocket = pockets[[a.id, code]]
              amount = if pocket
                pocket[:amount] + after_pocket.fetch([a.id, code], 0)
              else
                sums.fetch([a.id, code], 0)
              end
              rows << Row.new(account_id: a.id, currency: code, primary: false, amount: amount.to_d, observed_on: pocket&.dig(:observed_on))
            end
            [a.id, rows]
          end
        end
      end

      attr_reader :as_of

      def for_account(account) = by_account.fetch(account.id, [])

      # The rows of the currencies other than each account's own, for readers that take the primary balance
      # elsewhere (Fx::Portfolio).
      def others = by_account.values.flatten.reject(&:primary)

      # Estimates of not-yet-confirmed entries per account (original currency), for projected balances.
      def pending
        scope = Transaction.live.where(user_id: @user.id, bank_account_id: accounts.map(&:id))
          .where.not(bank_posting_status: %w[cancelled])
          .where(settlement_status: %w[unsettled partially_settled]).or(
            Transaction.live.where(user_id: @user.id, bank_account_id: accounts.map(&:id), bank_posting_status: "pending", settlement_status: "not_required")
          )
        scope = scope.where(booked_on: ..@as_of) if @as_of
        allocations = Facts.allocations_for(scope.pluck(:id))
        scope.includes(:statement, :bank_account).map do |t|
          r = Facts.resolve(t, allocations: allocations.fetch(t.id, []))
          {transaction_id: t.id, account_id: t.bank_account_id, estimated: r[:estimated], incomplete: r[:estimate_incomplete]}
        end
      end

      private

      def base
        # A transaction may be settled in instalments. Its cached total and latest date cannot
        # apportion that total across a balance observation or historical reporting date.
        parts = SettlementAllocation.joins(:settlement).merge(Settlement.confirmed)
          .where(user_id: @user.id, finance_settlements: {bank_account_id: accounts.map(&:id)})
          .select(:transaction_id, :settled_amount, "finance_settlements.settlement_date")
        scope = Transaction.live.where(user_id: @user.id, bank_account_id: accounts.map(&:id))
          .left_outer_joins(:statement, :bank_account)
          .joins("LEFT JOIN (#{parts.to_sql}) posting_parts ON posting_parts.transaction_id = finance_transactions.id")
        return scope unless @as_of
        scope.where(booked_on: ..@as_of).where("#{POSTING_DAY} <= ?", @as_of)
      end

      def posted_sums
        # The booking-day totals can be reused for today when all confirmed allocations
        # have already posted. A future settlement needs the dated allocation query below.
        if @facts && !Settlement.confirmed.where(user_id: @user.id, bank_account_id: accounts.map(&:id), settlement_date: (@as_of + 1)..).exists?
          ids = accounts.map(&:id).to_set
          return @facts.native_sums.select { |(account_id, _), _| ids.include?(account_id) }
        end
        # Snapshot accounts count only rows after their snapshot date in the primary currency.
        # Only confirmed postings create a currency line: a pending foreign purchase never opens a subledger.
        base.where("(finance_transactions.settlement_status = 'not_required' AND finance_transactions.bank_posting_status IN ('posted','reversed')) OR finance_transactions.settled_amount IS NOT NULL")
          .where("NOT finance_bank_accounts.balance_snapshot OR finance_transactions.booked_on > finance_bank_accounts.opening_balance_on OR #{Sql.currency} <> finance_bank_accounts.currency")
          .group(:bank_account_id, Arel.sql(Sql.currency)).sum(POSTING_AMOUNT)
          .transform_values(&:to_d)
      end

      def primary_amount(account, movement)
        return nil if account.balance_pending?
        return nil if account.balance_snapshot? && @as_of && account.opening_balance_on && account.opening_balance_on > @as_of
        account.opening_balance + movement
      end

      def latest_pockets
        scope = Fx::Portfolio::Pocket.where(bank_account_id: accounts.map(&:id))
        scope = scope.where(observed_on: ..@as_of) if @as_of
        scope.select("DISTINCT ON (bank_account_id, currency) *").order(:bank_account_id, :currency, observed_on: :desc)
          .to_h { |p| [[p.bank_account_id, p.currency], {amount: p.amount.to_d, observed_on: p.observed_on}] }
      end

      # {[account_id, currency] => Σ posted after that subledger's observation}: one statement for every pocket.
      def pocket_tail_sums(pockets)
        return {} if pockets.empty?
        connection = Transaction.connection
        values = pockets.map do |(account_id, code), pocket|
          "(#{Integer(account_id)}::bigint, #{connection.quote(code)}, #{connection.quote(pocket[:observed_on].iso8601)}::date)"
        end
        base.joins("INNER JOIN (VALUES #{values.join(", ")}) AS pockets(account_id, currency, observed_on) " \
          "ON pockets.account_id = finance_transactions.bank_account_id AND pockets.currency = #{Sql.currency}")
          .where("#{POSTING_DAY} > pockets.observed_on")
          .group("pockets.account_id", "pockets.currency").sum(POSTING_AMOUNT).transform_values(&:to_d)
      end
    end
  end
end
