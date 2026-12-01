module BillieCommand
  module Handlers
    # account.query: each open account with its current balance as the Accounts page computes it
    # (Finance::BankAccount.balances_for). An unknown balance stays unknown (never shown as 0). Credit
    # limits are not liabilities and are not shown as such.
    class AccountQuery < Base
      def run(step)
        type = step.params["account_type"]
        accounts = resolver.accounts
        accounts = accounts.select { |a| a.account_type == type } if type
        balances = Finance::BankAccount.balances_for(user)
        items = accounts.map do |account|
          balance = balances[account.id]
          {label: account_label(account), sub: account.localized_account_type.to_s, type: account.account_type, liability: account.liability?,
           amount: balance && money(account.liability? ? -balance : balance), currency: account.currency}
        end
        totals = items.select { |row| row[:amount] }.group_by { |row| row[:currency] }.map do |currency, rows|
          {currency: currency, amount: money(rows.sum { |row| BigDecimal(row[:amount]) })}
        end
        Outcome.new(card: {type: "list", metric: type ? "accounts_#{type}" : "accounts", count: items.size, items: items, totals: totals,
                           unknown: items.count { |row| row[:amount].nil? }, url: url(:finance_accounts)})
      end
    end
  end
end
