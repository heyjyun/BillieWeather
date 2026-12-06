require "test_helper"

# Market Data Engine: providers, shared caching, failover, staleness (spec §13/§15/§16). All market
# data in these tests is mocked — no live network calls.
class Finance::MarketDataTest < ActiveSupport::TestCase
  MD = Finance::MarketData
  FakeHttp = Struct.new(:payload, :error) do
    def get(_uri)
      raise(error || Finance::Fx::Providers::Unavailable, "mock") if error || payload.nil?
      payload
    end
  end

  setup { Rails.cache.clear }

  test "pricing_status reflects freshness bands" do
    assert_equal "live", MD::Domain.pricing_status(5)
    assert_equal "recent", MD::Domain.pricing_status(45)
    assert_equal "cached", MD::Domain.pricing_status(200)
    assert_equal "delayed", MD::Domain.pricing_status(1000)
    assert_equal "stale", MD::Domain.pricing_status(10_000_000)
    assert_equal "unavailable", MD::Domain.pricing_status(nil)
  end

  test "Coinbase provider parses a ticker price" do
    provider = MD::Providers::Coinbase.new(http: FakeHttp.new(%({"price":"65000.12"})))
    result = provider.fetch(asset_id: "btc")
    assert_equal BigDecimal("65000.12"), result[:price]
    assert_equal "coinbase", result[:source]
  end

  test "CoinGecko provider parses a simple-price payload" do
    provider = MD::Providers::CoinGecko.new(http: FakeHttp.new(%({"bitcoin":{"usd":64000.5}})))
    result = provider.fetch(asset_id: "btc")
    assert_equal BigDecimal("64000.5"), result[:price]
  end

  test "an invalid or non-positive price is treated as unavailable, never zero" do
    provider = MD::Providers::Coinbase.new(http: FakeHttp.new(%({"price":"0"})))
    assert_raises(MD::Providers::Unavailable) { provider.fetch(asset_id: "btc") }
  end

  test "Synchronizer fails over from Coinbase to CoinGecko" do
    stub_chain_for([failing_provider, working_provider("50000")]) do
      point = MD::Synchronizer.refresh!("btc")
      assert_equal "coingecko", point.source
      assert_equal BigDecimal(50000), point.price
      refute point.stale
    end
  end

  test "when every provider fails, the last valid price is kept and marked stale, never zeroed" do
    MD::Store.write(MD::PricePoint.new(asset_id: "btc", price: BigDecimal(42000), source: "coinbase", fetched_at: 1.hour.ago, stale: false))
    stub_chain_for([failing_provider]) do
      point = MD::Synchronizer.refresh!("btc")
      assert point.stale
      assert_equal "stale", point.status
      assert_equal BigDecimal(42000), point.price
    end
  end

  test "Synchronizer serves the cache within the provider's poll floor instead of refetching" do
    calls = 0
    provider = Class.new do
      define_method(:fetch) { |asset_id:|
        calls += 1
        {price: BigDecimal(1000), source: "coinbase", fetched_at: Time.now.utc}
      }
    end.new
    stub_chain_for([provider]) do
      MD::Synchronizer.refresh!("btc")
      MD::Synchronizer.refresh!("btc")
    end
    assert_equal 1, calls
  end

  test "Valuation marks the total incomplete when any holding's price is unavailable" do
    user = create(:onboarded_user)
    account = Finance::BankAccount.create!(user: user, manual: true, name: "X", account_type: "investment", crypto_kind: "exchange", currency: "USD")
    known = Finance::CryptoHolding.create!(bank_account: account, crypto_asset_id: "btc", quantity: "1")
    unknown_price_asset = Finance::CryptoHolding.create!(bank_account: account, crypto_asset_id: "doge", quantity: "1")
    MD::Store.write(MD::PricePoint.new(asset_id: "btc", price: BigDecimal(100), source: "coinbase", fetched_at: Time.current, stale: false))
    failing = failing_provider
    stub_chain_for(->(asset_id) { (asset_id == "btc") ? [] : [failing] }) do
      result = MD::Valuation.new(display_currency: "USD").value_for_account([known, unknown_price_asset])
      refute result[:complete]
      assert_nil result[:total]
    end
  end

  private

  # Minitest 6 dropped Minitest::Mock/Object#stub and this app has no mocking gem (no mocha,
  # no minitest-mock), so provider failover is faked by temporarily replacing the module method.
  def stub_chain_for(value)
    original = MD::Providers.method(:chain_for)
    replacement = value.respond_to?(:call) ? value : ->(_asset_id) { value }
    MD::Providers.define_singleton_method(:chain_for, &replacement)
    yield
  ensure
    MD::Providers.define_singleton_method(:chain_for, original)
  end

  def working_provider(price)
    Struct.new(:price) { def fetch(asset_id:) = {price: BigDecimal(self.price), source: "coingecko", fetched_at: Time.now.utc} }.new(price)
  end

  def failing_provider
    Struct.new(:x) { def fetch(asset_id:) = raise(Finance::MarketData::Providers::Unavailable, "down") }.new(nil)
  end
end
