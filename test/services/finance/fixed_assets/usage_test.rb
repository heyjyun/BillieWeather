require "test_helper"

# Units-of-production usage entry: preview (nothing saved) → confirm (saved, audited) → one-shot undo; a month
# without an entry is "not recorded", never 0; an Accounting Details edit keeps the recorded usage; tenant isolation.
class FinanceFixedAssetsUsageTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    travel_to Time.zone.local(2026, 12, 2, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @asset = Finance::FixedAsset.create!(user: @user, name: "Synthetic forklift", category: "equipment", currency: "USD", purchase_price: 10_000,
      acquired_on: Date.new(2026, 9, 1), financing_status: "fully_owned",
      accounting: {"method" => "units_of_production", "capitalized_cost" => "10000", "residual_value" => "0", "total_units" => "100000", "in_service_date" => "2026-09-01"})
  end

  teardown { travel_back }

  def usage(asset = @asset) = Finance::FixedAssets::Usage.new(asset: asset.reload, today: @user.finance_today)

  test "preview saves nothing; record! saves one month with an audit event; undo restores; a second undo is refused" do
    preview = usage.preview(period: "2026-10", units: "10,000")
    assert_equal BigDecimal("1000"), preview[:charge_after]
    assert_equal BigDecimal("0"), preview[:charge_before], "not recorded charges nothing"
    assert_equal BigDecimal("10000"), preview[:book_value_before]
    assert_equal BigDecimal("9000"), preview[:book_value_after]
    assert_nil @asset.reload.accounting["units_by_period"], "preview never saves"

    event = usage.record!(user: @user, period: "2026-10", units: "10000")
    assert_equal({"2026-10" => "10000.0"}, @asset.reload.accounting["units_by_period"])
    assert_equal BigDecimal("9000"), Finance::FixedAssets::BookValue.book_value(@asset, on: @user.finance_today)
    assert_equal "FixedAssetUsage", event.subject_type
    assert_equal %w[2026-09 2026-11 2026-12], usage.missing_periods, "months without usage are listed, not zero-filled"

    usage.undo!(user: @user, event_id: event.id)
    assert_nil @asset.reload.accounting.dig("units_by_period", "2026-10")
    assert_equal BigDecimal("10000"), Finance::FixedAssets::BookValue.book_value(@asset, on: @user.finance_today)
    error = assert_raises(Finance::FixedAssets::Usage::Invalid) { usage.undo!(user: @user, event_id: event.id) }
    assert_equal "already_undone", error.message
  end

  test "undo is refused when the month changed since" do
    event = usage.record!(user: @user, period: "2026-10", units: "10000")
    usage.record!(user: @user, period: "2026-10", units: "12000")
    error = assert_raises(Finance::FixedAssets::Usage::Invalid) { usage.undo!(user: @user, event_id: event.id) }
    assert_equal "changed_since", error.message
  end

  test "invalid months and units are refused; blank units clear a month" do
    %w[2027-01 2026-08 2026-13 bad].each do |period|
      error = assert_raises(Finance::FixedAssets::Usage::Invalid) { usage.preview(period: period, units: "1") }
      assert_equal "period_invalid", error.message, period
    end
    assert_raises(Finance::FixedAssets::Usage::Invalid) { usage.preview(period: "2026-10", units: "-1") }
    usage.record!(user: @user, period: "2026-10", units: "500")
    usage.record!(user: @user, period: "2026-10", units: "")
    assert_equal({}, @asset.reload.accounting["units_by_period"])
  end

  test "an Accounting Details edit that does not carry usage keeps the recorded usage" do
    usage.record!(user: @user, period: "2026-10", units: "10000")
    @asset.reload.update!(accounting: @asset.accounting.except("units_by_period").merge("notes" => "Serviced"))
    assert_equal({"2026-10" => "10000.0"}, @asset.reload.accounting["units_by_period"])
    assert_equal "Serviced", @asset.accounting["notes"]
  end

  test "a non units-of-production asset refuses usage" do
    other = Finance::FixedAsset.create!(user: @user, name: "Desk", category: "equipment", currency: "USD")
    error = assert_raises(Finance::FixedAssets::Usage::Invalid) { usage(other).preview(period: "2026-10", units: "1") }
    assert_equal "not_units_method", error.message
  end

  test "the asset page: enter → preview → confirm → undo, and another person's asset is not reachable" do
    sign_in @user
    get finance_fixed_asset_path(@asset)
    assert_response :success
    assert_select "#asset-usage #usage-form"
    assert_select "#usage-table tr[data-period='2026-10'][data-missing='true']"
    post finance_fixed_asset_usage_preview_path(@asset), params: {period: "2026-10", units: "10000"}
    follow_redirect!
    assert_select "#usage-preview"
    assert_nil @asset.reload.accounting["units_by_period"]
    post finance_fixed_asset_usage_path(@asset), params: {period: "2026-10", units: "10000"}
    assert_nil @asset.reload.accounting["units_by_period"], "saving needs the confirmation"
    post finance_fixed_asset_usage_path(@asset), params: {period: "2026-10", units: "10000", confirmed: "1"}
    follow_redirect!
    assert_equal "10000.0", @asset.reload.accounting.dig("units_by_period", "2026-10")
    assert_select "#usage-undo form"
    event = Finance::AuditEvent.where(user_id: @user.id, subject_type: "FixedAssetUsage").last
    post finance_fixed_asset_usage_undo_path(@asset), params: {event_id: event.id}
    assert_nil @asset.reload.accounting.dig("units_by_period", "2026-10")

    stranger = create(:onboarded_user, usage_region: "US")
    sign_in stranger
    post finance_fixed_asset_usage_path(@asset), params: {period: "2026-10", units: "1", confirmed: "1"}
    assert_response :not_found
    assert_nil @asset.reload.accounting.dig("units_by_period", "2026-10")
  end
end
