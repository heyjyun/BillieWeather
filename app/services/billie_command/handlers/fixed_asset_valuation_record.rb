module BillieCommand
  module Handlers
    # fixed_asset.valuation.record: a value the person states (their estimate or an appraisal). Earlier valuations
    # are kept; undo removes only the valuation this command added.
    class FixedAssetValuationRecord < Base
      include FixedAssetSupport

      def prepare(step, lock: false)
        asset, ask = asset_for(step)
        return ask if ask
        amount = money(step.params["amount"])
        day = step.params["date"] || today
        return Outcome.new(clarifications: [clarification("date", "date_in_future")]) if day > today
        source = step.params["source"].presence || "manual"
        current = Finance::FixedAssets::Portfolio.for(user).metrics_for(asset)[:current_value]
        rows = [{label: t("fields.current_value"), before: money_label(current, asset.currency), after: money_label(BigDecimal(amount), asset.currency)},
          {label: t("fields.valued_on"), before: nil, after: day.iso8601}, {label: t("fields.source"), before: nil, after: t("sources.#{source}")}]
        Outcome.new(card: {type: "change", entity: "fixed_asset_valuation", label: asset.name, changes: rows},
          operations: [{op: "create", target: {kind: "fixed_asset_valuation", id: "new", label: asset.name}, before: {}, after: {amount: amount, valued_on: day.iso8601, source: source}}],
          versions: {"fixed_asset:#{asset.id}" => version_of(asset)}, data: {asset_id: asset.id, amount: amount, valued_on: day.iso8601, source: source})
      end

      def execute(prepared)
        data = prepared.data
        asset = Finance::FixedAsset.find_by!(user_id: user.id, id: data[:asset_id])
        valuation = operations.record_valuation!(asset, amount: data[:amount], valued_on: data[:valued_on], source: data[:source])
        Outcome.new(card: prepared.card.merge(saved: true, url: asset_url(asset, anchor: "asset-valuation")),
          undo: {"valuation_id" => valuation.id, "version" => version_of(valuation)})
      rescue Finance::FixedAssets::Operations::Invalid => error
        refuse_operation(error)
      end

      def undo(payload)
        valuation = Finance::FixedAssetValuation.find_by(user_id: user.id, id: payload["valuation_id"])
        raise Conflict if valuation.nil? || version_of(valuation) != payload["version"]
        operations.remove_valuation!(valuation)
        {type: "undone", count: 1}
      end
    end
  end
end
