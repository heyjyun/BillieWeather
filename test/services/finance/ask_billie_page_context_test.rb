require "test_helper"

# AskBilliePageContext#account: BAIE's minimized context for the accounts page. A crypto account's
# live value is included as a total + freshness only (never the individual holdings), and an
# unavailable price is reported as incomplete rather than a silent zero (spec §16).
class Finance::AskBilliePageContextTest < ActiveSupport::TestCase
  MD = Finance::MarketData

  setup do
    Rails.cache.clear
    @user = create(:onboarded_user)
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Exchange", account_type: "investment", crypto_kind: "exchange", currency: "USD")
    Finance::CryptoHolding.create!(bank_account: @account, crypto_asset_id: "btc", quantity: "1")
  end

  test "a known price appears as a complete total with its freshness" do
    MD::Store.write(MD::PricePoint.new(asset_id: "btc", price: BigDecimal("30000"), source: "coinbase", fetched_at: Time.current, stale: false))
    original = MD::Providers.method(:chain_for)
    MD::Providers.define_singleton_method(:chain_for) { |_asset_id| [] }
    context = Finance::AskBilliePageContext.new(user: @user, page: "accounts", record_id: @account.id)
    crypto = context.to_h[:record][:crypto]
    assert_equal BigDecimal("30000"), BigDecimal(crypto[:value])
    assert crypto[:complete]
    refute_nil crypto[:as_of]
  ensure
    MD::Providers.define_singleton_method(:chain_for, original) if original
  end

  test "an unavailable price is reported as incomplete, never a silent zero" do
    failing = Struct.new(:x) { def fetch(asset_id:) = raise(MD::Providers::Unavailable, "down") }.new(nil)
    original = MD::Providers.method(:chain_for)
    MD::Providers.define_singleton_method(:chain_for) { |_asset_id| [failing] }
    context = Finance::AskBilliePageContext.new(user: @user, page: "accounts", record_id: @account.id)
    crypto = context.to_h[:record][:crypto]
    refute crypto[:complete]
    refute crypto.key?(:value)
  ensure
    MD::Providers.define_singleton_method(:chain_for, original) if original
  end

  test "a non-crypto account has no crypto key" do
    plain = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    context = Finance::AskBilliePageContext.new(user: @user, page: "accounts", record_id: plain.id)
    refute context.to_h[:record].key?(:crypto)
  end

  test "a budget's context carries its lifecycle status, so a draft is labeled rather than hidden" do
    draft = Finance::Budget.create!(user: @user, period: "month", amount: 300, alert_percent: 90, status: "draft")
    record = Finance::AskBilliePageContext.new(user: @user, page: "budgets", record_id: draft.id).to_h[:record]
    assert_equal "budget", record[:type]
    assert_equal "draft", record[:status]
  end
end
