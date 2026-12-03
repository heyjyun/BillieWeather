require "test_helper"

class Finance::CryptoHoldingTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Coinbase", account_type: "investment", crypto_kind: "exchange", currency: "USD")
  end

  test "rejects an unknown asset id" do
    holding = Finance::CryptoHolding.new(bank_account: @account, crypto_asset_id: "not_a_real_asset", quantity: "1")
    refute holding.valid?
    assert_includes holding.errors[:crypto_asset_id], "is invalid"
  end

  test "supports fractional, high-precision quantities exactly" do
    holding = Finance::CryptoHolding.create!(bank_account: @account, crypto_asset_id: "btc", quantity: "0.0000000123")
    assert_equal BigDecimal("0.0000000123"), holding.reload.quantity
  end

  test "one holding per asset per account" do
    Finance::CryptoHolding.create!(bank_account: @account, crypto_asset_id: "btc", quantity: "1")
    duplicate = Finance::CryptoHolding.new(bank_account: @account, crypto_asset_id: "btc", quantity: "2")
    refute duplicate.valid?
  end

  test "crypto_kind can only be set on an investment-class account" do
    checking = Finance::BankAccount.new(user: @user, manual: true, name: "Checking", account_type: "checking", crypto_kind: "exchange", currency: "USD")
    refute checking.valid?
    assert_includes checking.errors[:crypto_kind], "is invalid"
  end

  test "destroying the account destroys its holdings" do
    Finance::CryptoHolding.create!(bank_account: @account, crypto_asset_id: "eth", quantity: "2")
    assert_difference("Finance::CryptoHolding.count", -1) { @account.destroy! }
  end
end
