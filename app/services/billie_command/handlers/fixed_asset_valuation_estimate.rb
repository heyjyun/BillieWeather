module BillieCommand
  module Handlers
    # fixed_asset.valuation.estimate: the Valuation Engine's estimate from the evidence on file, saved only as a
    # suggestion (the person uses, adjusts or dismisses it on the asset page). Insufficient evidence is said plainly;
    # nothing is invented. Undo removes the suggestion while it is still a suggestion.
    class FixedAssetValuationEstimate < Base
      include FixedAssetSupport

      def prepare(step, lock: false)
        asset, ask = asset_for(step)
        return ask if ask
        result = Finance::FixedAssets::ValuationEngine.new(asset: asset, today: today).estimate
        raise Refused, "fixed_asset_valuation_insufficient_evidence" unless result.estimated?
        rows = [{label: t("fields.suggested_value"), before: nil, after: money_label(result.amount, result.currency)},
          {label: t("fields.method"), before: nil, after: I18n.t("billie.fixed_assets.valuation_methods.#{result.method}", default: result.method.to_s.humanize)},
          {label: t("fields.confidence"), before: nil, after: result.confidence ? t("confidence.#{result.confidence}") : t("unknown")}]
        if result.range_low && result.range_high
          rows << {label: t("fields.range"), before: nil, after: "#{money_label(result.range_low, result.currency)} – #{money_label(result.range_high, result.currency)}"}
        end
        rows << {label: t("fields.status"), before: nil, after: t("suggestion_only")}
        Outcome.new(card: {type: "change", entity: "fixed_asset_valuation", label: asset.name, changes: rows},
          operations: [{op: "create", target: {kind: "fixed_asset_valuation", id: "new", label: asset.name}, before: {}, after: {status: "suggested", amount: money(result.amount)}}],
          versions: {"fixed_asset:#{asset.id}" => version_of(asset)}, data: {asset_id: asset.id})
      end

      def execute(prepared)
        asset = Finance::FixedAsset.find_by!(user_id: user.id, id: prepared.data[:asset_id])
        valuation, _result = operations.suggest_valuation!(asset)
        Outcome.new(card: prepared.card.merge(saved: true, url: asset_url(asset, anchor: "asset-valuation")),
          undo: {"valuation_id" => valuation.id, "version" => version_of(valuation)})
      rescue Finance::FixedAssets::Operations::Invalid => error
        refuse_operation(error)
      end

      def undo(payload)
        valuation = Finance::FixedAssetValuation.find_by(user_id: user.id, id: payload["valuation_id"], status: "suggested")
        raise Conflict if valuation.nil? || version_of(valuation) != payload["version"]
        operations.remove_valuation!(valuation)
        {type: "undone", count: 1}
      end
    end
  end
end
