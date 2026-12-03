require "test_helper"

# Reports › Fixed assets: the book depreciation schedule and disposals summary render the same Accounting Engine
# figures as the register and the asset page, "Not specified" instead of 0, and the unverified-estimate label on the
# valuation page. Synthetic data only; no provider or AI is called.
class FinanceFixedAssetsReportsAccountingTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  def today = @user.finance_today

  def asset(**attributes)
    defaults = {user: @user, name: "Synthetic machine", category: "equipment", currency: "USD", purchase_price: 12_000, financing_status: "fully_owned"}
    Finance::FixedAsset.create!(defaults.merge(acquired_on: Date.new(2025, 1, 1)).merge(attributes))
  end

  test "report period shows the book schedule and disposals with the engine's figures" do
    policy = {method: "straight_line", capitalized_cost: "12000", in_service_date: "2025-01-01", useful_life_months: 60, residual_value: "2000"}
    held = asset(accounting: policy)
    bare = asset(name: "Synthetic bare laptop")
    sold = asset(name: "Synthetic sold machine", accounting: policy, disposed_on: Date.new(2026, 6, 20), disposal_price: 9_000, disposal_costs: 500,
      disposal_method: "sale")
    from = Date.new(2026, 1, 1)
    to = Date.new(2026, 11, 30)
    get finance_ledger_report_path(preset: "custom", start_date: from.iso8601, end_date: to.iso8601)
    assert_response :success

    row = Finance::FixedAssets::Portfolio.for(@user).depreciation_schedule(from: from, to: [to, today].min).find { |r| r[:asset].id == held.id }
    register = Finance::FixedAssets::Accounting::Register.row(held, on: [to, today].min)
    assert_equal register[:net_book_value], row[:closing_book_value]
    assert_select "#report-depreciation-schedule tr[data-asset-id=#{held.id}] td[data-book-value=?]", row[:closing_book_value].to_s("F")
    assert_select "#report-depreciation-schedule tr[data-asset-id=#{held.id}] td[data-depreciation=?]", row[:depreciation].to_s("F")
    assert_select "#report-depreciation-schedule tr[data-asset-id=#{bare.id}][data-status=not_configured]", /Not specified/
    assert_select "#report-depreciation-schedule tr[data-asset-id=#{bare.id}]" do |rows|
      assert_no_match(/\$0\.00/, rows.text, "no policy is never shown as zero")
    end

    # 18 months × 166.67 = 3,000.06 → carrying 8,999.94; net 8,500 → loss −499.94.
    assert_select "#report-disposals tr[data-asset-id=#{sold.id}] td[data-carrying=?]", "8999.94"
    assert_select "#report-disposals tr[data-asset-id=#{sold.id}] td[data-gain-loss=?]", "-499.94"
    assert_select "#report-disposals tr[data-asset-id=#{sold.id}]", /Sale/

    get finance_fixed_asset_path(sold)
    assert_select "#disposal-summary", /8,999\.94/
    assert_select "#disposal-summary", /-\$499\.94|−\$499\.94|\$-499\.94/
  end

  test "an asking-price-only suggestion is labelled as not a verified market value" do
    record = asset(name: "Synthetic camera")
    post estimate_finance_fixed_asset_path(record), params: {comparables: {"0" => {kind: "asking", amount: "900", label: "Synthetic listing"}}}
    suggestion = record.valuations.reload.sole
    assert_equal ["asking_prices", "asking_price", "user_comparables"], [suggestion.method, suggestion.evidence.sole["kind"], suggestion.evidence.sole["source"]]
    get finance_fixed_asset_path(record)
    assert_select "#suggestion-#{suggestion.id} [data-unverified]", "Not a verified market value"
    assert_select "#suggestion-#{suggestion.id}", /Synthetic listing · Asking price \(not a sale\)/
  end

  test "Reports state the dated reporting-period rule" do
    Finance::FixedAsset.create!(user: @user, name: "Synthetic van", category: "vehicle", currency: "USD", purchase_price: 30_000,
      acquired_on: Date.new(2024, 1, 15), depreciation_method: "straight_line", useful_life_months: 60)
    get finance_ledger_report_path
    assert_response :success
    assert_select "[data-period-rule='2026-12-02']"
  end
end
