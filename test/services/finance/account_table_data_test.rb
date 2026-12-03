require "test_helper"

# AccountTableData#consolidated: the Accounts & Assets page's (and, via the net worth summary
# partial, the Dashboard's) no-JS summary tile. Crypto holdings add to "net"/"financial" the same way
# everywhere else does, never silently absent or zeroed just because the account has no ledger balance.
class Finance::AccountTableDataTest < ActiveSupport::TestCase
  MD = Finance::MarketData

  setup do
    Rails.cache.clear
    @user = create(:onboarded_user)
    @today = @user.finance_today
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1"}, provider: "Fixture",
      effective_on: @today - 1, fetched_at: Time.now.utc.iso8601), synchronized_at: Time.now.utc)
    @crypto_account = Finance::BankAccount.create!(user: @user, manual: true, name: "Exchange", account_type: "investment", crypto_kind: "exchange", currency: "USD")
    Finance::CryptoHolding.create!(bank_account: @crypto_account, crypto_asset_id: "btc", quantity: "1")
    MD::Store.write(MD::PricePoint.new(asset_id: "btc", price: BigDecimal("30000"), source: "coinbase", fetched_at: Time.current, stale: false))
    original = MD::Providers.method(:chain_for)
    MD::Providers.define_singleton_method(:chain_for) { |_asset_id| [] }
    @restore_providers = -> { MD::Providers.define_singleton_method(:chain_for, original) }
  end

  teardown { @restore_providers.call }

  test "a crypto-only user's summary shows the live value instead of '-- (nil)'" do
    profile = Finance::Profile.find_or_create_by!(user: @user)
    data = Finance::AccountTableData.new(user: @user, profile: profile, today: @today)
    summary = data.consolidated
    refute_nil summary
    assert_equal BigDecimal("30000"), BigDecimal(summary[:net])
    assert_equal BigDecimal("30000"), BigDecimal(summary[:financial])
    assert summary[:complete]
  end
end
