module BillieCommand
  module Handlers
    # balance.query: one account's balance, or the dashboard's available funds (liquid accounts, valued
    # in the base currency by Finance::Fx::Portfolio). Unknown stays unknown.
    class BalanceQuery < Base
      def run(step)
        if step.params["account"]
          resolution = resolver.account(step.params["account"])
          unless resolution.found?
            return Outcome.new(clarifications: [clarification("account", (resolution.status == :ambiguous) ? "account_ambiguous" : "account_missing", options: resolution.options)])
          end
          account = resolution.value
          balance = Finance::BankAccount.balances_for(user)[account.id]
          return Outcome.new(card: {type: "query", metric: "account_balance", label: account_label(account), currency: account.currency,
                                    amount: balance && money(account.liability? ? -balance : balance), liability: account.liability?, url: url(:finance_accounts)}.compact)
        end
        funds = Finance::Fx::Portfolio.new(user: user, on: today).value(to: base_currency)
        amount = funds[:available_funds]
        Outcome.new(card: {type: "query", metric: "available_funds", currency: base_currency, amount: amount && money(BigDecimal(amount.to_s)),
                           known_amount: (amount.nil? && funds[:available_known_funds]) ? money(BigDecimal(funds[:available_known_funds].to_s)) : nil,
                           missing: funds[:liquid_balances_missing].to_i, url: url(:finance_accounts)}.compact)
      end
    end
  end
end
