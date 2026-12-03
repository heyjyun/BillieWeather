require "test_helper"

# Finance::MarketData::Portfolio: the net-worth addition for crypto holdings (spec §13/§16), mirroring
# Finance::FixedAssets::Portfolio#net_worth_addition. All market data in these tests is mocked — no
# live network calls (see test/services/finance/market_data_test.rb for the stubbing convention).
class Finance::MarketData::PortfolioTest < ActiveSupport::TestCase
  MD = Finance::MarketData

  setup { Rails.cache.clear }

  test "held? and holdings are false/empty for a user with no crypto accounts" do
    user = create(:onboarded_user)
    portfolio = MD::Portfolio.for(user)
    refute portfolio.held?
    assert_empty portfolio.rows
    assert_equal({amount: 0.to_d, unknown: 0, currency: portfolio.currency}, portfolio.net_worth_addition)
  end

  test "net_worth_addition sums known holdings and counts the rest, never coercing an unavailable price to zero" do
    user = create(:onboarded_user)
    account = Finance::BankAccount.create!(user: user, manual: true, name: "Crypto", account_type: "investment", crypto_kind: "exchange", currency: "USD")
    known = Finance::CryptoHolding.create!(bank_account: account, crypto_asset_id: "btc", quantity: "2")
    unknown = Finance::CryptoHolding.create!(bank_account: account, crypto_asset_id: "doge", quantity: "1")
    MD::Store.write(MD::PricePoint.new(asset_id: "btc", price: BigDecimal("100"), source: "coinbase", fetched_at: Time.current, stale: false))
    account.update!(archived_at: Time.current)
    excluded = Finance::BankAccount.create!(user: user, manual: true, name: "Excluded", include_in_net_worth: false, account_type: "investment", crypto_kind: "exchange", currency: "USD")
    Finance::CryptoHolding.create!(bank_account: excluded, crypto_asset_id: "btc", quantity: "100")
    failing = failing_provider
    stub_chain_for(->(asset_id) { (asset_id == "btc") ? [] : [failing] }) do
      portfolio = MD::Portfolio.for(user, currency: "USD")
      assert portfolio.held?
      addition = portfolio.net_worth_addition
      assert_equal BigDecimal("200"), addition[:amount]
      assert_equal 1, addition[:unknown]
      assert_equal "USD", addition[:currency]
      rows = portfolio.rows
      assert_equal 3, rows.size
      assert_equal account.id, rows.first[:bank_account_id]
      refute rows.find { |r| r[:asset_id] == "doge" }[:complete]
    end
  end

  private

  def stub_chain_for(value)
    original = MD::Providers.method(:chain_for)
    replacement = value.respond_to?(:call) ? value : ->(_asset_id) { value }
    MD::Providers.define_singleton_method(:chain_for, &replacement)
    yield
  ensure
    MD::Providers.define_singleton_method(:chain_for, original)
  end

  def failing_provider
    Struct.new(:x) { def fetch(asset_id:) = raise(Finance::MarketData::Providers::Unavailable, "down") }.new(nil)
  end
end
