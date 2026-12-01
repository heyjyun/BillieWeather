module BillieCommand
  module Handlers
    # net_worth.query: the same formula as the Fixed Assets net-worth summary: the accounts' net worth
    # (assets − liabilities of accounts included in net worth; loans are already there) + the gross value
    # of held fixed assets marked "include in net worth". Equity is not added (it would subtract loans twice).
    class NetWorthQuery < Base
      def run(_step)
        accounts = Finance::BankAccount.net_worth_for(user)
        portfolio = Finance::FixedAssets::Portfolio.for(user) if Finance::ModuleCatalog.enabled?("fixed_assets")
        addition = portfolio&.held&.any? ? portfolio.net_worth_addition : nil
        currency = accounts[:currency]
        convertible = addition.nil? || addition[:currency] == currency
        total = (accounts[:net_worth] + (addition ? addition[:amount] : 0) if accounts[:net_worth] && convertible)
        breakdown = [
          {key: "assets", amount: accounts[:assets] && money(accounts[:assets])},
          {key: "liabilities", amount: accounts[:liabilities] && money(accounts[:liabilities])},
          ({key: "fixed_assets", amount: money(addition[:amount]), unknown: addition[:unknown]} if addition)
        ].compact
        Outcome.new(card: {type: "query", metric: "net_worth", currency: currency, amount: total && money(total), missing: accounts[:missing].to_i + addition.to_h[:unknown].to_i,
                           breakdown: breakdown, url: url(:finance_accounts)}.compact)
      end
    end
  end
end
