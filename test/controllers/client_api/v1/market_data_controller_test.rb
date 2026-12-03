require "test_helper"

class ClientApi::V1::MarketDataControllerTest < ActionDispatch::IntegrationTest
  test "signed-in apps get shared cached prices; anonymous requests cannot" do
    get "/api/client/v1/market_data/prices", params: {asset_ids: ["btc"]}
    assert_response :unauthorized

    user = create(:onboarded_user)
    stub_chain_for([fake_provider(BigDecimal("42000"))]) do
      get "/api/client/v1/market_data/prices", params: {asset_ids: ["btc"]},
        headers: {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}
    end
    assert_response :success
    assert_equal "42000.0", response.parsed_body["prices"].first["price_usd"]
  end

  private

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
