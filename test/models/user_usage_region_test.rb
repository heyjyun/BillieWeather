require "test_helper"

class UserUsageRegionTest < ActiveSupport::TestCase
  test "new users may leave the region unset" do
    [nil, "", "  "].each_with_index do |value, index|
      user = create(:user, usage_region: value, email: "no-region-#{index}@example.com")
      assert_nil user.reload.usage_region
      assert user.usage_region_pending?
      assert_not user.usage_region_set?
    end
    google_user = create(:user, google_uid: "optional-region-google-user", usage_region: nil)
    assert_nil google_user.reload.usage_region
  end

  test "supported region codes normalize and persist and can be cleared again" do
    user = create(:user, usage_region: " jp ")
    assert_equal "JP", user.reload.usage_region
    assert user.usage_region_set?

    assert user.update(usage_region: "us")
    assert_equal "US", user.reload.usage_region
    assert_not user.usage_region_pending?
    [nil, "", "  "].each do |value|
      user.update_columns(usage_region: "US", usage_region_pending: false)
      assert user.reload.update(usage_region: value)
      assert_nil user.reload.usage_region
      assert user.usage_region_pending?
    end
  end

  test "Global Citizen is an explicit supported region and satisfies required selection" do
    user = create(:user, usage_region: " xg ")
    assert_equal "XG", user.reload.usage_region
    assert user.usage_region_set?
    assert_not user.usage_region_pending?
    assert user.update_columns(usage_region: "US")
    assert user.update_columns(usage_region: "XG")
    assert_equal "XG", user.reload.usage_region
  end

  test "region list includes major regions and excludes arbitrary values" do
    %w[US CN JP KR GB CA AU DE FR IN SG HK TW BR MX ZA AE RU].each do |code|
      assert_includes UsageRegion::CODES, code
    end
    assert_includes UsageRegion::CODES, UsageRegion::OTHER_CODE
    user = create(:user, usage_region: "XO")
    assert user.valid?
    # Only mainstream countries are offered; everyone else picks Other.
    %w[XX ZZ Atlantis USA 12 KP IR CU SY BY AQ VA].each do |value|
      user.usage_region = value
      assert_not user.valid?, "Accepted unsupported usage region #{value.inspect}"
      assert user.errors.of_kind?(:usage_region, :inclusion)
    end
    assert_equal "XO", user.reload.usage_region
  end

  test "existing users without a region keep it unset until they choose one" do
    user = create(:user)
    user.update_columns(usage_region: nil, usage_region_pending: true)
    user.reload

    assert user.update(first_name: "Alex")
    assert_nil user.reload.usage_region
    assert user.usage_region_pending?
    assert user.update(usage_region: "")
    assert_nil user.reload.usage_region
    assert user.update(usage_region: "CN")
    assert_equal "CN", user.reload.usage_region
    assert_not user.usage_region_pending?
  end

  test "database constraints still reject unsupported codes and a NULL region not marked unset" do
    assert_raises(ActiveRecord::StatementInvalid) do
      User.transaction(requires_new: true) do
        User.insert_all!([{email: "missing-region-db@example.com", created_at: Time.current, updated_at: Time.current}])
      end
    end

    user = create(:user, usage_region: "US")
    [nil, "XX", "", "us"].each do |value|
      assert_raises(ActiveRecord::StatementInvalid) do
        User.transaction(requires_new: true) { user.update_columns(usage_region: value) }
      end
      assert_equal "US", user.reload.usage_region
    end
    assert user.update_columns(usage_region: "CA")
    assert_equal "CA", user.reload.usage_region
  end
end
