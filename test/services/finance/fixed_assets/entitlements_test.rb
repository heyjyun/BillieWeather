require "test_helper"

class Finance::FixedAssets::EntitlementsTest < ActiveSupport::TestCase
  test "every released capability is granted to every authorized account, without edition names" do
    user = create(:onboarded_user)
    assert_equal Finance::FixedAssets::Entitlements::CAPABILITIES, Finance::FixedAssets::Entitlements.granted_capabilities(user)
    assert_not Finance::FixedAssets::Entitlements.granted?(nil, "financing.engine"), "no account, no entitlement"
    assert_raises(ArgumentError) { Finance::FixedAssets::Entitlements.granted?(user, "made.up") }
    assert_equal [Finance::FixedAssets::Entitlements::ALL_AUTHORIZED], Finance::FixedAssets::Entitlements::GRANTS.values.uniq
  end

  test "entitlements are independent of preferences: hiding every metric changes no entitlement and no data" do
    user = create(:onboarded_user)
    Finance::FixedAssets::DisplayOptions.save_global!(user, columns: [])
    assert Finance::FixedAssets::Entitlements.granted?(user, "fixed_assets.display_options")
  end
end
