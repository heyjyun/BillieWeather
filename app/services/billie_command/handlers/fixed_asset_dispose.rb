module BillieCommand
  module Handlers
    # fixed_asset.dispose (high risk, explicit acknowledgement): records a sale/trade-in/donation/retirement/write-off
    # with proceeds and costs. The preview shows the carrying amount, the book gain or loss and the remaining debt;
    # linked loans are never paid off by a disposal. Undo reinstates the asset when unchanged since.
    class FixedAssetDispose < Base
      include FixedAssetSupport

      def prepare(step, lock: false)
        asset, ask = asset_for(step)
        return ask if ask
        asset.lock! if lock
        day = step.params["date"] || today
        return Outcome.new(clarifications: [clarification("date", "date_in_future")]) if day > today
        method = step.params["method"].presence || "sale"
        proceeds = step.params["proceeds"] && money(step.params["proceeds"])
        if proceeds.nil? && method == "sale"
          return Outcome.new(clarifications: [clarification("proceeds", "missing")])
        end
        costs = step.params["costs"] && money(step.params["costs"])
        preview = operations.disposal_preview(asset, disposed_on: day, proceeds: proceeds || "0", costs: costs || "0")
        currency = asset.currency
        rows = [{label: t("fields.disposal_method"), before: nil, after: I18n.t("billie.fixed_assets.disposal.methods.#{method}", default: method.humanize)},
          {label: t("fields.disposed_on"), before: nil, after: day.iso8601},
          {label: t("fields.proceeds"), before: nil, after: money_label(proceeds && BigDecimal(proceeds), currency)},
          {label: t("fields.costs"), before: nil, after: money_label(costs ? BigDecimal(costs) : BigDecimal(0), currency)},
          {label: I18n.t("billie.fixed_assets.disposal.carrying_amount"), before: nil, after: money_label(preview[:carrying_amount], currency)},
          {label: I18n.t("billie.fixed_assets.disposal.book_gain_loss"), before: nil, after: money_label(preview[:gain_or_loss], currency)}]
        if asset.liability_links.exists?
          rows << {label: t("fields.remaining_debt"), before: nil, after: "#{money_label(preview[:remaining_debt], currency)} · #{t("loans_not_settled")}"}
        end
        Outcome.new(card: {type: "change", entity: "fixed_asset", label: asset.name, destructive: true, changes: rows},
          operations: [{op: "update", target: {kind: "fixed_asset", id: asset.id.to_s, label: asset.name}, before: {disposed_on: nil},
            after: {disposed_on: day.iso8601, disposal_method: method, disposal_price: proceeds, disposal_costs: costs}}],
          versions: {"fixed_asset:#{asset.id}" => version_of(asset)},
          data: {asset_id: asset.id, disposed_on: day.iso8601, proceeds: proceeds, costs: costs, method: method})
      end

      def execute(prepared)
        data = prepared.data
        asset = Finance::FixedAsset.find_by!(user_id: user.id, id: data[:asset_id])
        operations.dispose!(asset, disposed_on: data[:disposed_on], proceeds: data[:proceeds], costs: data[:costs], method: data[:method])
        Outcome.new(card: prepared.card.merge(saved: true, url: asset_url(asset)), undo: {"asset_id" => asset.id, "version" => version_of(asset.reload)})
      rescue Finance::FixedAssets::Operations::Invalid => error
        refuse_operation(error)
      end

      def undo(payload)
        asset = Finance::FixedAsset.find_by(user_id: user.id, id: payload["asset_id"])
        raise Conflict if asset.nil? || version_of(asset) != payload["version"]
        operations.reinstate!(asset)
        {type: "undone", count: 1}
      end
    end
  end
end
