require "test_helper"

# net_worth.query (BAIE): accounts' net worth + fixed assets' addition + crypto holdings' live value
# (spec §13/§16). Crypto accounts carry no ledger balance, so their value is added, never left out and
# never coerced to zero when a price is unavailable. Market data is mocked — no live network calls.
class NetWorthQueryTest < ActiveSupport::TestCase
  include BillieCommand
  include BillieCommand::Handlers
  MD = Finance::MarketData

  setup do
    Rails.cache.clear
    @user = create(:onboarded_user, usage_region: "US")
    @context = ContextBuilder.new(@user).build(locale: "en")
    @resolver = Execution::EntityResolver.new(@user, @context)
    @urls = ->(name, **params) { "/#{name}?#{params.to_query}" }
  end

  def handler(klass) = klass.new(user: @user, context: @context, resolver: @resolver, urls: @urls)

  test "crypto holdings add to net worth and appear in the breakdown" do
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Crypto", account_type: "investment", crypto_kind: "exchange", currency: "USD")
    Finance::CryptoHolding.create!(bank_account: account, crypto_asset_id: "btc", quantity: "1")
    MD::Store.write(MD::PricePoint.new(asset_id: "btc", price: BigDecimal("30000"), source: "coinbase", fetched_at: Time.current, stale: false))
    stub_chain_for([]) do
      card = handler(NetWorthQuery).run(nil).card
      crypto_line = card[:breakdown].find { |b| b[:key] == "crypto" }
      refute_nil crypto_line
      assert_equal 0, crypto_line[:unknown]
      assert_equal "30000.00", crypto_line[:amount]
    end
  end

  test "an unavailable crypto price is counted as missing, never silently treated as zero" do
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Crypto", account_type: "investment", crypto_kind: "exchange", currency: "USD")
    Finance::CryptoHolding.create!(bank_account: account, crypto_asset_id: "btc", quantity: "1")
    failing = Struct.new(:x) { def fetch(asset_id:) = raise(MD::Providers::Unavailable, "down") }.new(nil)
    stub_chain_for([failing]) do
      card = handler(NetWorthQuery).run(nil).card
      crypto_line = card[:breakdown].find { |b| b[:key] == "crypto" }
      refute_nil crypto_line
      assert_equal 1, crypto_line[:unknown]
      assert card[:missing].to_i >= 1
      assert_nil card[:amount], "unknown holdings must not produce a complete net worth"
    end
  end

  private

  def stub_chain_for(value)
    original = MD::Providers.method(:chain_for)
    MD::Providers.define_singleton_method(:chain_for) { |_asset_id| value }
    yield
  ensure
    MD::Providers.define_singleton_method(:chain_for, original)
  end
end
