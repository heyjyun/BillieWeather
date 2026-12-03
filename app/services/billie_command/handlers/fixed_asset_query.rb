module BillieCommand
  module Handlers
    # fixed_asset.query: Finance::FixedAssets::Portfolio totals (market value, linked liabilities, equity). Each asset
    # says whether its market value is verified, estimated (not verified) or unknown, and whether it is stale; the
    # book value is never given as a market value (Finance::FixedAssets::Values).
    class FixedAssetQuery < Base
      def run(_step)
        portfolio = Finance::FixedAssets::Portfolio.for(user)
        totals = portfolio.totals
        items = portfolio.held.first(10).map do |asset|
          m = portfolio.metrics_for(asset)
          value = m[:current_value]
          basis = value ? I18n.t("billie.fixed_assets.values.basis.#{m[:value_basis]}") : I18n.t("billie.fixed_assets.values.no_market_value")
          sub = [basis, (I18n.t("billie.fixed_assets.values.stale") if m[:value_stale])].compact.join(" · ")
          {label: asset.name.to_s.first(60), sub: sub, amount: value && money(value), currency: asset.currency}
        end
        Outcome.new(card: {type: "list", metric: "fixed_assets", count: portfolio.held.size, items: items, currency: portfolio.currency,
                           totals: %i[current_value liabilities equity].map { |key| {key: key.to_s, currency: portfolio.currency, amount: money(totals[key][:amount]), unknown: totals[key][:unknown]} },
                           url: url(:finance_fixed_assets)})
      end
    end
  end
end
