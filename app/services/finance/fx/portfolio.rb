module Finance
  module Fx
    class Portfolio
      class Pocket < ActiveRecord::Base
        self.table_name = "finance_currency_balances"
        belongs_to :bank_account, class_name: "Finance::BankAccount"
        validates :currency, inclusion: {in: Registry::SELECTABLE}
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

      def initialize(user:, on:, store: Store.new)
        @user, @on, @store = user, on, store
      end

      def value(to:, account_id: nil, snapshot_id: nil, show_change: false)
        accounts = @user.finance_bank_accounts.ordered.to_a
        accounts.select! { |a| a.id.to_s == account_id.to_s } if account_id
        accounts.select! { |a| a.include_in_net_worth } unless account_id
        profile = @user.finance_profile || Profile.new(currency: "USD")
        amounts = accounts.group_by(&:currency).flat_map do |code, group|
          source = OverviewData.new(user: @user, profile: profile, accounts: group, account: nil, currency: code, today: @on, period: nil)
          values = code.present? ? source.balances.index_by { |row| row[:account].id } : {}
          group.map do |account|
            {account: account.id.to_s, currency: code, liability: account.liability?, amount: values.dig(account.id, :amount)}
          end
        end
        by_id = accounts.index_by(&:id)
        Pocket.where(bank_account_id: by_id.keys, observed_on: ..@on)
          .select("DISTINCT ON (bank_account_id, currency) *").order(:bank_account_id, :currency, observed_on: :desc).each do |row|
          amounts << {account: row.bank_account_id.to_s, currency: row.currency, liability: by_id.fetch(row.bank_account_id).liability?, amount: row.amount}
        end
        sheet = @store.latest(on: @on, id: snapshot_id)
        result = Valuation.new(snapshot: sheet, on: @on).position(holdings: amounts, to: to)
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
