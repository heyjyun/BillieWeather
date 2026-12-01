module BillieCommand
  module Handlers
    # fixed_asset.query: Finance::FixedAssets::Portfolio totals (current value, linked liabilities, equity).
    class FixedAssetQuery < Base
      def run(_step)
        portfolio = Finance::FixedAssets::Portfolio.for(user)
        totals = portfolio.totals
        items = portfolio.held.first(10).map do |asset|
          value = portfolio.metrics_for(asset)[:current_value]
          {label: asset.name.to_s.first(60), amount: value && money(value), currency: asset.currency}
        end
        Outcome.new(card: {type: "list", metric: "fixed_assets", count: portfolio.held.size, items: items, currency: portfolio.currency,
                           totals: %i[current_value liabilities equity].map { |key| {key: key.to_s, currency: portfolio.currency, amount: money(totals[key][:amount]), unknown: totals[key][:unknown]} },
                           url: url(:finance_fixed_assets)})
      end
    end
  end
end
