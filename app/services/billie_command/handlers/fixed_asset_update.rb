module BillieCommand
  module Handlers
    # fixed_asset.update: name, type, use, purchase price or acquisition date of one asset. Undo restores the
    # previous values when the asset was not changed since.
    class FixedAssetUpdate < Base
      include FixedAssetSupport

      FIELDS = {"new_name" => "name", "new_asset_type" => "asset_type", "new_asset_use" => "asset_use",
                "new_purchase_price" => "purchase_price", "new_acquired_on" => "acquired_on"}.freeze

      def prepare(step, lock: false)
        asset, ask = asset_for(step)
        return ask if ask
        asset.lock! if lock
        changes = FIELDS.each_with_object({}) do |(param, field), out|
          value = step.params[param]
          next if value.nil? || value.to_s.empty?
          out[field] = if value.respond_to?(:iso8601)
            value.iso8601
          else
            (value.is_a?(BigDecimal) ? money(value) : value.to_s)
          end
        end
        return Outcome.new(clarifications: [clarification("new_name", "nothing_to_change")]) if changes.empty?
        before = operations.values(asset).slice(*changes.keys)
        rows = changes.map { |field, value| {label: t("fields.#{field}"), before: display(field, before[field], asset), after: display(field, value, asset)} }
        Outcome.new(card: {type: "change", entity: "fixed_asset", label: asset.name, changes: rows},
          operations: [{op: "update", target: {kind: "fixed_asset", id: asset.id.to_s, label: asset.name}, before: before, after: changes}],
          versions: {"fixed_asset:#{asset.id}" => version_of(asset)}, data: {asset_id: asset.id, changes: changes, before: before})
      end

      def execute(prepared)
        asset = Finance::FixedAsset.find_by!(user_id: user.id, id: prepared.data[:asset_id])
        operations.update!(asset, prepared.data[:changes])
        Outcome.new(card: prepared.card.merge(saved: true, url: asset_url(asset)),
          undo: {"asset_id" => asset.id, "before" => prepared.data[:before], "version" => version_of(asset.reload)})
      rescue Finance::FixedAssets::Operations::Invalid => error
        refuse_operation(error)
      end

      def undo(payload)
        asset = Finance::FixedAsset.find_by(user_id: user.id, id: payload["asset_id"])
        raise Conflict if asset.nil? || version_of(asset) != payload["version"]
        operations.update!(asset, payload["before"])
        {type: "undone", count: 1}
      end

      private

      def display(field, value, asset)
        return t("unknown") if value.nil?
        case field
        when "asset_type" then type_label(value)
        when "asset_use" then use_label(value)
        when "purchase_price" then money_label(BigDecimal(value.to_s), asset.currency)
        else value.to_s
        end
      end
    end
  end
end
