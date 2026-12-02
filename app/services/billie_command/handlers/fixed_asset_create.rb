module BillieCommand
  module Handlers
    # fixed_asset.create: a new fixed asset from what the person stated. Unstated values stay unknown; financing
    # defaults to "add later" (debt unknown, never zero). Undo removes the asset while nothing else was attached.
    class FixedAssetCreate < Base
      include FixedAssetSupport

      def prepare(step, lock: false)
        params = step.params
        text = [params["name"], params["description"]].compact.join(" ")
        name = params["name"].presence || Finance::FixedAssets::Assistant.name_from(params["description"].to_s)
        return Outcome.new(clarifications: [clarification("name", "missing")]) if name.blank?
        type = params["asset_type"].presence || guess_type(text)
        currency = params["currency"].presence || base_currency
        role = params["amount_role"].presence || "purchase_price"
        attrs = {"name" => name.to_s.squish.first(100), "asset_type" => type, "currency" => currency,
                 "asset_use" => params["asset_use"].presence || "unspecified", "financing" => params["financing"].presence || "unspecified",
                 "acquired_on" => params["acquired_on"]&.iso8601}
        attrs[(role == "current_value") ? "current_value" : "purchase_price"] = params["amount"] && money(params["amount"])
        attrs.compact!
        category = Finance::FixedAssets::Taxonomy.category_for(type) || "other"
        rows = [
          {label: t("fields.type"), before: nil, after: type_label(type)},
          {label: t("fields.category"), before: nil, after: I18n.t("billie.fixed_assets.categories.#{category}", default: category.humanize)},
          {label: t("fields.purchase_price"), before: nil, after: money_label(attrs["purchase_price"], currency)},
          {label: t("fields.current_value"), before: nil, after: money_label(attrs["current_value"], currency)},
          {label: t("fields.asset_use"), before: nil, after: use_label(attrs["asset_use"])},
          {label: t("fields.financing"), before: nil, after: t("financing.#{attrs["financing"]}")}
        ]
        rows << {label: t("fields.acquired_on"), before: nil, after: attrs["acquired_on"]} if attrs["acquired_on"]
        Outcome.new(card: {type: "change", entity: "fixed_asset", label: attrs["name"], changes: rows},
          operations: [{op: "create", target: {kind: "fixed_asset", id: "new", label: attrs["name"]}, before: {}, after: attrs}],
          versions: {"fixed_asset:new" => Digest::SHA256.hexdigest(attrs.sort.to_h.to_json).first(32)}, data: {attrs: attrs})
      end

      def execute(prepared)
        asset = operations.create!(prepared.data[:attrs])
        Outcome.new(card: prepared.card.merge(saved: true, url: asset_url(asset)), undo: {"asset_id" => asset.id, "version" => version_of(asset.reload)})
      rescue Finance::FixedAssets::Operations::Invalid => error
        refuse_operation(error)
      end

      def undo(payload)
        asset = Finance::FixedAsset.find_by(user_id: user.id, id: payload["asset_id"])
        raise Conflict if asset.nil? || version_of(asset) != payload["version"]
        operations.remove_created!(asset)
        {type: "undone", count: 1}
      rescue Finance::FixedAssets::Operations::Invalid
        raise Conflict
      end
    end
  end
end
