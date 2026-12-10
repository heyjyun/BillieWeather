module Finance
  module Fx
    class Portfolio
      class Pocket < ActiveRecord::Base
        self.table_name = "finance_currency_balances"
        belongs_to :bank_account, class_name: "Finance::BankAccount"
        validates :currency, inclusion: {in: Registry::SELECTABLE}
        validates :amount, :observed_on, presence: true
        validate do
          errors.add(:currency, :invalid) if currency == bank_account&.currency
          if amount && Registry::UNITS.key?(currency)
            raw = Registry.decimal(amount_before_type_cast)
            errors.add(:amount, :invalid) unless raw == raw.round(Registry::UNITS.fetch(currency))
          end
        rescue ArgumentError
          errors.add(:amount, :invalid)
        end
      end

      # `facts` (optional): the AccountFacts of this user for `on`, shared with the caller's other readers.
      # `natives` (optional): the Amounts::NativeBalances of every account of this user as of `on`, likewise.
      def initialize(user:, on:, store: Store.new, facts: nil, natives: nil)
        @user, @on, @store, @facts, @natives = user, on, store, facts, natives
      end

      def value(to:, account_id: nil, snapshot_id: nil, show_change: false, snapshot: nil)
        accounts = @user.finance_bank_accounts.ordered.to_a
        accounts.select! { |a| a.id.to_s == account_id.to_s } if account_id
        profile = @user.finance_profile || Profile.new(currency: "USD")
        # One pass over the ledger for every currency group (and none when account_id narrowed the list: the
        # facts are the whole owner's either way).
        facts = @facts || AccountFacts.new(user: @user, today: @on, profile_currency: profile.currency, accounts: (accounts unless account_id))
        amounts = accounts.group_by(&:currency).flat_map do |code, group|
          source = OverviewData.new(user: @user, profile: profile, accounts: group, account: nil, currency: code, today: @on, period: nil, facts: facts)
          values = code.present? ? source.balances.index_by { |row| row[:account].id } : {}
          group.map do |account|
            {account: account.id.to_s, currency: code, liability: account.liability?, amount: values.dig(account.id, :amount)}
          end
        end
        by_id = accounts.index_by(&:id)
        # Every other currency of an account is its subledger in that currency, as Amounts::NativeBalances defines
        # it and the Accounts page shows it (multi-currency-ledger.md §4): the latest observation plus what posted
        # after it, or the posted rows alone when nothing was observed. Never the raw observation (PWA-022).
        # An account whose own currency was never named stays out except for what was observed (Fx policy: its
        # rows are not a balance until the owner names the currency).
        natives = @natives if @natives && account_id.nil? && @natives.as_of == @on
        natives ||= Amounts::NativeBalances.new(user: @user, as_of: @on, account_ids: accounts.map(&:id), facts: facts, accounts: accounts)
        natives.others.each do |row|
          account = by_id[row.account_id]
          next unless account && (account.currency.present? || row.observed_on)
          amounts << {account: account.id.to_s, currency: row.currency, liability: account.liability?, amount: row.amount}
        end
        sheet = snapshot || @store.latest(on: @on, id: snapshot_id)
        valuation = Valuation.new(snapshot: sheet, on: @on)
        eligible = accounts.index_by { |a| a.id.to_s }
        liquid = ->(a) { %w[cash checking savings payment_app].include?(a.account_type) }
        net = amounts.select { |h| account_id || eligible.fetch(h[:account]).include_in_net_worth }
        cash = amounts.select { |h| (a = eligible.fetch(h[:account])) && !a.archived? && liquid.call(a) }
        if account_id.nil?
          today = @user.finance_today
          profile_cash = accounts.select { |a| a.currency == profile.currency && liquid.call(a) }
          override = profile.manual_balance? && (profile.balance_as_of == @on || @on == today) &&
            profile_cash.none?(&:manual?)
          extra = profile.cash_on_hand if (profile.cash_on_hand_on && profile.cash_on_hand_on <= @on) ||
            (@on == today && profile.cash_on_hand.to_d.positive?)
          if override
            covered = profile_cash.map { |a| a.id.to_s }
            represented = ->(h) { covered.include?(h[:account]) && h[:currency] == profile.currency }
            entered = {account: "profile_balance", currency: profile.currency, amount: profile.current_balance, liability: false}
            cash = cash.reject(&represented) + [entered]
            net = net.reject(&represented) + [entered] if profile_cash.none? { |a| a.archived? || !a.include_in_net_worth }
          end
          if extra
            entered = {account: "cash_on_hand", currency: profile.currency, amount: extra, liability: false}
            cash << entered
            net << entered
          end
        end
        result = valuation.position(holdings: net, to: to)
        available = valuation.position(holdings: cash, to: to) if cash.any?
        result[:available_funds] = available&.dig(:totals, :net_worth)
        result[:liquid_balances_missing] = available&.dig(:missing)
        # What is known of it when some liquid balance could not be valued (callers flag it as incomplete).
        result[:available_known_funds] = available&.dig(:known_totals, :net_worth)
        if show_change && sheet
          previous = @store.latest(on: sheet.effective_on - 1)
          if previous
            opening = self.class.new(user: @user, on: previous.effective_on, store: @store).value(to: to, account_id: account_id, snapshot_id: previous.id)
            revalued = Valuation.new(snapshot: sheet, on: @on).position(to: to, holdings: opening[:rows].map do |row|
              {account: row[:account], amount: row[:original_amount], currency: row[:original_currency], liability: row[:liability]}
            end)
            if opening[:complete] && revalued[:complete] && result[:complete]
              first, mid, last = [opening, revalued, result].map { |v| Registry.decimal(v[:totals][:net_worth]) }
              result[:attribution] = {from: previous.effective_on.iso8601, fx_change: Registry.fixed(mid - first, Registry::UNITS[to]),
                balance_change: Registry.fixed(last - mid, Registry::UNITS[to]), total_change: Registry.fixed(last - first, Registry::UNITS[to])}
            end
          end
        end
        result.merge(as_of: @on.iso8601, provider: sheet&.provider, effective_on: sheet&.effective_on&.iso8601)
      end
    end
  end
end
