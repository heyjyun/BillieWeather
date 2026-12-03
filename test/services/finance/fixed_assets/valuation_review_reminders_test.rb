require "test_helper"

# Configurable valuation review reminders: the scheduled review marks due assets (no outside request, no value
# created); the reminder shows on the asset page and in the observations; recording a market value or marking the
# review done moves the next date; a book-value copy never answers a review.
class FinanceFixedAssetsValuationReviewRemindersTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    travel_to Time.zone.local(2026, 12, 2, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @asset = Finance::FixedAsset.create!(user: @user, name: "Synthetic car", category: "vehicle", currency: "USD", purchase_price: 30_000,
      acquired_on: Date.new(2025, 1, 1), financing_status: "fully_owned", valuation_refresh: "monthly")
  end

  teardown { travel_back }

  def today = @user.finance_today

  test "the scheduled review marks due assets without creating values or calling anything outside" do
    manual = Finance::FixedAsset.create!(user: @user, name: "Ring", category: "precious_metals", currency: "USD")
    assert_no_difference -> { Finance::FixedAssetValuation.count } do
      Finance::FixedAssetValuationRefreshJob.perform_now
    end
    assert_equal today, @asset.reload.valuation_next_review_on
    assert_nil manual.reload.valuation_next_review_on, "manual assets are never scheduled"
    assert_equal [@asset.id], Finance::FixedAssets::ValuationReview.due_for(@user).map(&:id)
    codes = Finance::FixedAssets::Insights.new(portfolio: Finance::FixedAssets::Portfolio.for(@user)).for_asset(@asset).map { |row| row[:code] }
    assert_includes codes, :valuation_review_due
  end

  test "a confirmed market valuation answers the review; a book-value copy does not" do
    @asset.update_columns(valuation_next_review_on: today)
    @asset.valuations.create!(user: @user, amount: 25_000, valued_on: today, source: "other", note: I18n.t("billie.fixed_assets.insights.book_value_note", locale: :en))
    assert_equal today, @asset.reload.valuation_next_review_on
    @asset.valuations.create!(user: @user, amount: 26_000, valued_on: today, source: "manual")
    assert_equal today + 30, @asset.reload.valuation_next_review_on
    refute Finance::FixedAssets::ValuationReview.due?(@asset, today: today)
  end

  test "mark reviewed keeps the value, moves the next review and is audited" do
    @asset.update_columns(valuation_next_review_on: today - 3)
    sign_in @user
    get finance_fixed_asset_path(@asset)
    assert_select "#valuation-review-due"
    assert_select "#mark-reviewed"
    assert_no_difference -> { Finance::FixedAssetValuation.count } do
      post finance_fixed_asset_valuation_reviewed_path(@asset)
    end
    assert_equal today + 30, @asset.reload.valuation_next_review_on
    assert Finance::AuditEvent.where(user_id: @user.id, subject_type: "FixedAsset", action: "update").exists?
    stranger = create(:onboarded_user, usage_region: "US")
    sign_in stranger
    post finance_fixed_asset_valuation_reviewed_path(@asset)
    assert_response :not_found
  end

  test "the asset page separates estimated and verified values and marks a stale one" do
    @asset.valuations.create!(user: @user, amount: 24_000, valued_on: today << 8, source: "manual")
    sign_in @user
    get finance_fixed_asset_path(@asset)
    assert_response :success
    assert_select "#valuation-summary [data-value-kind='estimated'] .fa-stale"
    assert_select "#valuation-summary [data-value-kind='verified'] .bw-asset-unknown"
    assert_select "#valuation-history [data-value-kind='estimated']"
    assert_select "#asset-metrics .fa-stale"
  end
end
