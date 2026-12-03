require "test_helper"

# Fixed Assets icons come from the one shared icon set (packages/design-tokens icons = FinanceHelper#finance_icon).
class FinanceFixedAssetsIconsTest < ActionView::TestCase
  include FinanceHelper

  test "vehicle types get their own vehicle glyph, never the globe" do
    icons = Finance::FixedAssets::Icons
    assert_equal "car", icons.for_type("car", "vehicle")
    assert_equal "motorcycle", icons.for_type("motorcycle", "vehicle")
    assert_equal "truck", icons.for_type("commercial_vehicle", "vehicle")
    assert_equal "boat", icons.for_type("other_vehicle", "vehicle")
    assert_equal "car", icons.for_type(nil, "vehicle")
    Finance::FixedAssets::Taxonomy::TYPES.each do |type, (category, _)|
      refute_equal "globe", icons.for_type(type, category), type
    end
  end

  test "every Asset Type and category maps to a glyph the shared icon helper draws (not the file fallback)" do
    file = finance_icon("file")
    Finance::FixedAssets::Icons.names.each do |name|
      refute_equal file, finance_icon(name), "#{name} is missing from FinanceHelper#finance_icon"
    end
    Finance::FixedAssets::Taxonomy::TYPES.each do |type, (category, _)|
      assert_includes Finance::FixedAssets::Icons.names, Finance::FixedAssets::Icons.for_type(type, category)
    end
    assert_equal "layers", Finance::FixedAssets::Icons.for_type("unknown", "custom_category")
  end

  test "the asset card draws the vehicle glyph" do
    asset = Finance::FixedAsset.new(name: "Truck", category: "vehicle", asset_type: "commercial_vehicle", currency: "USD")
    assert_equal finance_icon("truck", size: 18), finance_icon(Finance::FixedAssets::Icons.for(asset), size: 18)
  end
end
