module BillieCommand
  module Handlers
    # net_worth.query: the same formula as the Fixed Assets net-worth summary: the accounts' net worth
    # (assets − liabilities of accounts included in net worth; loans are already there) + the gross value
    # of held fixed assets marked "include in net worth" + the live value of crypto holdings (their
    # accounts carry no ledger balance, so there is no double-count risk). Equity is not added for fixed
    # assets (it would subtract loans twice).
    class NetWorthQuery < Base
      def run(_step)
        accounts = Finance::BankAccount.net_worth_for(user)
        portfolio = Finance::FixedAssets::Portfolio.for(user) if Finance::ModuleCatalog.enabled?("fixed_assets")
        addition = portfolio&.held&.any? ? portfolio.net_worth_addition : nil
        currency = accounts[:currency]
        crypto = Finance::MarketData::Portfolio.for(user, currency: currency)
        crypto_addition = crypto.held? ? crypto.net_worth_addition : nil
        convertible = [addition, crypto_addition].compact.all? { |a| a[:currency] == currency }
        missing = accounts[:missing].to_i + addition.to_h[:unknown].to_i + crypto_addition.to_h[:unknown].to_i
        total = if accounts[:net_worth] && convertible && missing.zero?
          accounts[:net_worth] + (addition ? addition[:amount] : 0) + (crypto_addition ? crypto_addition[:amount] : 0)
        end
        breakdown = [
          {key: "assets", amount: accounts[:assets] && money(accounts[:assets])},
          {key: "liabilities", amount: accounts[:liabilities] && money(accounts[:liabilities])},
          ({key: "fixed_assets", amount: money(addition[:amount]), unknown: addition[:unknown]} if addition),
          ({key: "crypto", amount: money(crypto_addition[:amount]), unknown: crypto_addition[:unknown]} if crypto_addition)
        ].compact
        Outcome.new(card: {type: "query", metric: "net_worth", currency: currency, amount: total && money(total),
                           missing: missing,
                           breakdown: breakdown, url: url(:finance_accounts)}.compact)
      end
    end
  end
end
