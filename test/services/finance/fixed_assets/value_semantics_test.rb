require "test_helper"

# Owner decision 2026-12-02: book value is never a market value; unknown market value stays unknown. One contract
# (Finance::FixedAssets::Values) separates acquisition cost, book value, estimated and verified market value, debt and
# the equities derived from each. Synthetic data only, no AI.
class FinanceFixedAssetsValueSemanticsTest < ActiveSupport::TestCase
  setup do
    travel_to Time.zone.local(2026, 12, 2, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
  end

  teardown { travel_back }

  def today = @user.finance_today

  def depreciating(name = "Delivery van", **attrs)
    Finance::FixedAsset.create!({user: @user, name: name, category: "vehicle", currency: "USD", purchase_price: 30_000, acquired_on: Date.new(2024, 1, 15),
                                 depreciation_method: "straight_line", useful_life_months: 60, financing_status: "fully_owned"}.merge(attrs))
  end

  def portfolio = Finance::FixedAssets::Portfolio.for(@user)

  test "an asset with a book value but no market valuation has an UNKNOWN market value (no book fallback)" do
    asset = depreciating
    m = portfolio.metrics_for(asset)
    assert_nil m[:current_value]
    assert_nil m[:value_basis]
    assert_nil m[:value_on]
    assert_nil m[:equity], "market equity is unknown without a market value"
    assert_includes m[:missing], :valuation
    assert_equal BigDecimal("13000.00"), m[:book_value], "book value is still calculated (labelled as book value)"
    assert_equal BigDecimal("13000.00"), m[:book_equity], "book equity = book value - debt (fully owned: 0 debt)"
    totals = portfolio.totals
    assert_equal 1, totals[:current_value][:unknown]
    assert_equal 0, totals[:current_value][:amount]
    addition = portfolio.net_worth_addition
    assert_equal 0, addition[:amount], "net worth never adds a book value as if it were market value"
    assert_equal 1, addition[:unknown]
    assert_nil portfolio.summary[:net_equity], "net equity is not given while a market value is unknown"
  end

  test "a valuation that only copied the book value is kept in history but is not a market value" do
    asset = depreciating
    copy = asset.valuations.create!(user: @user, amount: 13_000, valued_on: today, source: "other", note: I18n.t("billie.fixed_assets.insights.book_value_note", locale: :zh_CN.to_s.tr("_", "-")))
    assert_equal :not_market, Finance::FixedAssets::Values.kind(copy)
    m = portfolio.metrics_for(asset.reload)
    assert_nil m[:current_value]
    assert asset.valuations.exists?(copy.id), "nothing is deleted or rewritten"
  end

  test "no new valuation may copy the book value (method book_value is refused)" do
    asset = depreciating
    valuation = asset.valuations.new(user: @user, amount: 13_000, valued_on: today, source: "other", method: "book_value")
    refute valuation.valid?
    assert valuation.errors.key?(:method)
  end

  test "estimated and verified market values are separate; the newer is the headline with its basis" do
    asset = depreciating("Rental condo", category: "real_estate", purchase_price: 300_000, financing_status: "fully_owned", depreciation_method: "none", useful_life_months: nil)
    asset.valuations.create!(user: @user, amount: 410_000, valued_on: today - 200, source: "appraisal", method: "professional_appraisal")
    asset.valuations.create!(user: @user, amount: 430_000, valued_on: today - 10, source: "manual", method: "user_estimate")
    m = portfolio.metrics_for(asset.reload)
    assert_equal 430_000, m[:current_value]
    assert_equal "estimated", m[:value_basis]
    assert_equal 430_000, m[:estimated_market_value]
    assert_equal 410_000, m[:verified_market_value]
    assert_equal 410_000, m[:verified_market_equity]
    assert_equal 430_000, m[:estimated_market_equity]
    assert_nil m[:book_equity], "no accounting policy: book equity is unknown, never the market figure"
    assert_equal "Estimated, not a verified market value", I18n.t("billie.fixed_assets.values.basis.#{m[:value_basis]}", locale: :en)
  end

  test "debt unknown keeps every equity unknown" do
    asset = depreciating(financing_status: "unspecified")
    asset.valuations.create!(user: @user, amount: 20_000, valued_on: today, source: "manual")
    m = portfolio.metrics_for(asset.reload)
    assert_equal 20_000, m[:current_value]
    assert_nil m[:liabilities]
    assert_nil m[:equity]
    assert_nil m[:book_equity]
    assert_nil m[:estimated_market_equity]
  end

  test "the person's share applies to every value figure" do
    asset = depreciating(ownership_percent: 50)
    asset.valuations.create!(user: @user, amount: 20_000, valued_on: today, source: "manual")
    m = portfolio.metrics_for(asset.reload)
    assert_equal 10_000, m[:current_value]
    assert_equal BigDecimal("6500.00"), m[:book_value]
    assert_equal BigDecimal("6500.00"), m[:book_equity]
  end

  test "stale market values are flagged by asset type; insights never offer the book value as a value" do
    asset = depreciating
    asset.valuations.create!(user: @user, amount: 18_000, valued_on: today << 7, source: "manual")
    m = portfolio.metrics_for(asset.reload)
    assert m[:value_stale], "vehicle threshold is 6 months"
    rows = Finance::FixedAssets::Insights.new(portfolio: portfolio).for_asset(asset)
    stale = rows.find { |row| row[:code] == :stale_value }
    assert stale
    assert_equal({months: 6}, stale[:params])
    assert rows.none? { |row| row.key?(:suggestion) }, "no 'use the book value' suggestion"
    home = depreciating("House", category: "real_estate", depreciation_method: "none", useful_life_months: nil)
    home.valuations.create!(user: @user, amount: 400_000, valued_on: today << 7, source: "manual")
    refute portfolio.metrics_for(home.reload)[:value_stale], "real estate threshold is 12 months"
  end

  test "an asset without a market valuation gets the no_value observation even when it has a book value" do
    asset = depreciating
    rows = Finance::FixedAssets::Insights.new(portfolio: portfolio).for_asset(asset)
    assert_includes rows.map { |row| row[:code] }, :no_value
  end

  test "the AI payload labels book value and market value separately and never fills one from the other" do
    asset = depreciating
    payload = Finance::FixedAssets::Insights.new(portfolio: portfolio).minimized_payload(asset)
    figures = payload[:assets].first[:figures]
    assert_nil figures[:current_value]
    assert_equal "13000.0", figures[:book_value]
    assert_nil figures[:value_basis]
  end

  test "Billie's asset answer says when a market value is unknown or only estimated" do
    depreciating
    asset = depreciating("Lake house", category: "real_estate", depreciation_method: "none", useful_life_months: nil)
    asset.valuations.create!(user: @user, amount: 500_000, valued_on: today, source: "manual")
    handler = BillieCommand::Handlers::FixedAssetQuery.new(user: @user, context: nil, resolver: nil, urls: ->(name, **params) { "/#{name}?#{params.to_query}" })
    outcome = I18n.with_locale(:en) { handler.run(nil) }
    items = outcome.card[:items].index_by { |item| item[:label] }
    assert_nil items["Delivery van"][:amount]
    assert_equal "No market value recorded", items["Delivery van"][:sub]
    assert_equal "Estimated, not a verified market value", items["Lake house"][:sub]
  end

  test "no vehicle shows the globe: the page helper and the taxonomy use the shared Icons map" do
    helper = ApplicationController.helpers
    %w[car motorcycle commercial_vehicle other_vehicle].each do |type|
      asset = Finance::FixedAsset.new(name: "Synthetic #{type}", category: "vehicle", asset_type: type, currency: "USD")
      refute_equal "globe", helper.asset_icon(asset), type
      assert_equal Finance::FixedAssets::Icons.for(asset), helper.asset_icon(asset)
    end
    assert_equal "car", helper.asset_icon(Finance::FixedAsset.new(name: "Untyped", category: "vehicle", currency: "USD"))
    assert_equal "car", Finance::FixedAssets::Taxonomy::CATEGORY_ICONS["vehicle"]
  end

  test "revaluation in Reports ignores book-value copies" do
    asset = depreciating
    asset.valuations.create!(user: @user, amount: 20_000, valued_on: Date.new(2025, 12, 10), source: "manual")
    asset.valuations.create!(user: @user, amount: 13_000, valued_on: Date.new(2026, 6, 10), source: "other", note: I18n.t("billie.fixed_assets.insights.book_value_note", locale: :en))
    changes = portfolio.non_cash_changes(from: Date.new(2026, 1, 1), to: Date.new(2026, 11, 30))
    assert_equal 0, changes[:revaluation], "a copied book value is not a change in market value"
  end
end
