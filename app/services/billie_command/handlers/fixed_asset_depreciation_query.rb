module BillieCommand
  module Handlers
    # fixed_asset.depreciation.query: book figures from the Accounting Engine (method, accumulated depreciation, net
    # book value, this year's charge). Assets without an accounting policy say "not specified", never 0; book value is
    # labelled as book value, not market value.
    class FixedAssetDepreciationQuery < Base
      include FixedAssetSupport

      def run(step)
        assets = if step.params["asset"].present?
          asset, ask = asset_for(step)
          return ask if ask
          [asset]
        else
          Finance::FixedAssets::Portfolio.for(user).held.first(20)
        end
        items = assets.map do |asset|
          summary = operations.accounting_summary(asset)
          method = summary[:method].presence || "not_specified"
          method_label = I18n.t("billie.fixed_assets.accounting_fields_options.method.#{method}", default: method.to_s.humanize)
          sub = if summary[:net_book_value].nil?
            "#{method_label} · #{t("depreciation.not_calculated")}"
          else
            [method_label, "#{t("depreciation.accumulated")} #{money_label(summary[:accumulated_depreciation], asset.currency)}",
              "#{t("depreciation.this_year")} #{money_label(summary[:year_to_date_depreciation], asset.currency)}"].join(" · ")
          end
          {label: "#{asset.name.to_s.first(60)} · #{t("depreciation.book_value")}", sub: sub, amount: summary[:net_book_value] && money(summary[:net_book_value]), currency: asset.currency}
        end
        Outcome.new(card: {type: "list", metric: t("depreciation.title"), count: items.size, items: items, url: own_path(:finance_fixed_assets, view: "accounting")})
      end
    end
  end
end
