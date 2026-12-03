module Finance
  module FixedAssets
    # The shared icon (FinanceHelper#finance_icon / packages/design-tokens icons) for one fixed asset: by its Asset
    # Type when the type has its own glyph (vehicles: car, truck, motorcycle, boat), else by its category. Every
    # name returned here exists in the shared icon set (test/services/finance/fixed_assets/icons_test.rb).
    module Icons
      TYPE_ICONS = {"car" => "car", "motorcycle" => "motorcycle", "commercial_vehicle" => "truck", "other_vehicle" => "boat"}.freeze
      CATEGORY_ICONS = {"real_estate" => "home", "vehicle" => "car", "equipment" => "laptop", "precious_metals" => "badge", "other" => "layers"}.freeze
      FALLBACK = "layers".freeze

      module_function

      def for(asset) = for_type(asset.asset_type, asset.category)

      def for_type(asset_type, category)
        TYPE_ICONS[asset_type.to_s] || CATEGORY_ICONS[category.to_s] || FALLBACK
      end

      def names = (TYPE_ICONS.values + CATEGORY_ICONS.values + [FALLBACK]).uniq
    end
  end
end
