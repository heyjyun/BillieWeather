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

      # `facts` (optional): the AccountFacts of this user for `as_of`; the posted sums then come from its pass.
      # `accounts` (optional): the accounts named by `account_ids`, already loaded by the caller.
      def initialize(user:, as_of: nil, account_ids: nil, facts: nil, accounts: nil)
        @user, @as_of, @account_ids = user, as_of, account_ids
        @accounts = accounts.select { |a| a.user_id == user.id && (account_ids.nil? || account_ids.include?(a.id)) }.sort_by { |a| [a.sort_order, a.id] } if accounts
        @facts = facts if facts && as_of && facts.today == as_of && facts.user.id == user.id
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

      def for_account(account) = by_account.fetch(account.id, [])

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
        scope = Transaction.live.where(user_id: @user.id, bank_account_id: accounts.map(&:id))
          .left_outer_joins(:statement, :bank_account)
        @as_of ? scope.where(booked_on: ..@as_of) : scope
      end

      def posted_sums
        if @facts
          ids = accounts.map(&:id).to_set
          return @facts.native_sums.select { |(account_id, _), _| ids.include?(account_id) }
        end
        # Snapshot accounts count only rows after their snapshot date in the primary currency.
        # Only confirmed postings create a currency line: a pending foreign purchase never opens a subledger.
        base.where("(finance_transactions.settlement_status = 'not_required' AND finance_transactions.bank_posting_status IN ('posted','reversed')) OR finance_transactions.settled_amount IS NOT NULL")
          .where("NOT finance_bank_accounts.balance_snapshot OR finance_transactions.booked_on > finance_bank_accounts.opening_balance_on OR #{Sql.currency} <> finance_bank_accounts.currency")
          .group(:bank_account_id, Arel.sql(Sql.currency)).sum(Sql.posted_amount)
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

      def pocket_tail_sums(pockets)
        pockets.each_with_object({}) do |((account_id, code), pocket), out|
          out[[account_id, code]] = base.where(bank_account_id: account_id).where("#{Sql.currency} = ?", code)
            .where("COALESCE(finance_transactions.settled_on, finance_transactions.booked_on) > ?", pocket[:observed_on]).sum(Sql.posted_amount).to_d
        end
      end
    end
  end
end
