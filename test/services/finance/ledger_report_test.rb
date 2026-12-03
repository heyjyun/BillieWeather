require "test_helper"

# LedgerReport#net_worth: crypto holdings add to today's point-in-time figure, never to a past-dated
# one (the Market Data Engine caches live prices, not a historical time series — spec §13/§16).
class Finance::LedgerReportTest < ActiveSupport::TestCase
  MD = Finance::MarketData

  setup do
    Rails.cache.clear
    @user = create(:onboarded_user)
    @today = @user.finance_today
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1"}, provider: "Fixture",
      effective_on: @today - 1, fetched_at: Time.now.utc.iso8601), synchronized_at: Time.now.utc)
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 100, opening_balance_on: @today - 30)
    @crypto_account = Finance::BankAccount.create!(user: @user, manual: true, name: "Exchange", account_type: "investment", crypto_kind: "exchange", currency: "USD")
    Finance::CryptoHolding.create!(bank_account: @crypto_account, crypto_asset_id: "btc", quantity: "1")
    MD::Store.write(MD::PricePoint.new(asset_id: "btc", price: BigDecimal("30000"), source: "coinbase", fetched_at: Time.current, stale: false))
    original = MD::Providers.method(:chain_for)
    MD::Providers.define_singleton_method(:chain_for) { |_asset_id| [] }
    @restore_providers = -> { MD::Providers.define_singleton_method(:chain_for, original) }
  end

  teardown { @restore_providers.call }

  test "today's net worth includes the live crypto value on top of the ledger total" do
    report = Finance::LedgerReport.new(user: @user, start_date: @today, end_date: @today)
    totals = report.net_worth[:totals]
    assert_equal BigDecimal("30100"), BigDecimal(totals[:net_worth])
  end

  test "fixed asset market value follows ownership and disposal on the report date" do
    asset = Finance::FixedAsset.create!(user: @user, name: "Fixture home", category: "real_estate", currency: "USD",
      acquired_on: @today - 10, ownership_percent: 50, disposed_on: @today, disposal_method: "sale")
    asset.valuations.create!(user: @user, valued_on: @today - 5, amount: 400, source: "appraisal", method: "professional_appraisal")
    asset.valuations.create!(user: @user, valued_on: @today - 5, amount: 800, source: "manual")
    before_sale = Finance::LedgerReport.new(user: @user, start_date: @today - 10, end_date: @today - 1).net_worth
    assert_equal 300, BigDecimal(before_sale.fetch(:totals).fetch(:net_worth))
    assert_equal 30100, BigDecimal(Finance::LedgerReport.new(user: @user, start_date: @today, end_date: @today).net_worth.fetch(:totals).fetch(:net_worth))
    unvalued = Finance::LedgerReport.new(user: @user, start_date: @today - 10, end_date: @today - 6).net_worth
    assert_nil unvalued[:totals]
    assert_equal 1, unvalued[:missing]
    assert_equal 100, BigDecimal(unvalued.fetch(:known_totals).fetch(:net_worth))
  end

  test "a past-dated report excludes crypto rather than back-applying today's price" do
    report = Finance::LedgerReport.new(user: @user, start_date: @today - 10, end_date: @today - 5)
    totals = report.net_worth[:totals]
    assert_equal BigDecimal("100"), BigDecimal(totals[:net_worth])
  end
end
