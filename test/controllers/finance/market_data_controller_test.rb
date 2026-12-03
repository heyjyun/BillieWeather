require "test_helper"

class Finance::MarketDataControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup { @user = create(:onboarded_user) }

  test "assets searches the crypto registry by symbol or name" do
    sign_in @user
    get finance_market_data_assets_path, params: {q: "bitcoin"}
    assert_response :success
    assert_includes response.parsed_body["assets"].map { |a| a["id"] }, "btc"
  end

  test "prices returns a provider price per requested asset, never a live network call in tests" do
    sign_in @user
    stub_chain_for([fake_provider(BigDecimal("50000"))]) do
      get finance_market_data_prices_path, params: {asset_ids: ["btc"]}
    end
    assert_response :success
    row = response.parsed_body["prices"].first
    assert_equal "btc", row["asset_id"]
    assert_equal "50000.0", row["price_usd"]
  end

  test "signed-out visitors cannot read market data" do
    get finance_market_data_assets_path, params: {q: "bitcoin"}
    assert_response :redirect
  end

  private

  # Minitest 6 has no Object#stub (see test/services/finance/market_data_test.rb) — swap the module
  # method directly instead of hitting Coinbase/CoinGecko for real in a controller test.
  def stub_chain_for(value)
    original = Finance::MarketData::Providers.method(:chain_for)
    Finance::MarketData::Providers.define_singleton_method(:chain_for) { |*| value }
    yield
  ensure
    Finance::MarketData::Providers.define_singleton_method(:chain_for, original)
  end

  def fake_provider(price)
    Struct.new(:price) { def fetch(asset_id:) = {price: self.price, source: "coinbase", fetched_at: Time.now.utc} }.new(price)
  end
end
