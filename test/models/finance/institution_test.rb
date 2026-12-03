require "test_helper"

# Finance::InstitutionDomain — the global registry read from
# packages/finance-core/schema/institutions.json (spec §4/§5).
class Finance::InstitutionDomainTest < ActiveSupport::TestCase
  test "finds a known institution by id" do
    assert_equal "Chase", Finance::InstitutionDomain.find("chase")["display_name"]["en"]
  end

  test "searches by alias and abbreviation" do
    assert_includes Finance::InstitutionDomain.search("cmb").map { |i| i["id"] }, "cmb"
    assert_includes Finance::InstitutionDomain.search("jpmorgan").map { |i| i["id"] }, "chase"
  end

  test "searches by localized name" do
    results = Finance::InstitutionDomain.search("支付宝", locale: "zh-CN")
    assert_includes results.map { |i| i["id"] }, "alipay"
  end

  test "exact match ranks above a substring match" do
    results = Finance::InstitutionDomain.search("citi")
    assert_equal "citi", results.first["id"]
  end

  test "Alipay recommends Digital Wallet, CNY and the liquid category hint" do
    alipay = Finance::InstitutionDomain.find("alipay")
    assert_equal "payment_app", alipay["default_account_type_hint"]
    assert_equal "CNY", alipay["recommended_currency"]
    assert_equal "liquid", alipay["category_hint"]
  end

  test "Chase has no account type hint — the person must choose" do
    assert_nil Finance::InstitutionDomain.find("chase")["default_account_type_hint"]
  end

  test "Coinbase recommends an investment account with the exchange crypto kind" do
    coinbase = Finance::InstitutionDomain.find("coinbase")
    assert_equal "investment", coinbase["default_account_type_hint"]
    assert_equal "exchange", coinbase["crypto_kind"]
    assert_equal "crypto", coinbase["category_hint"]
  end

  test "MetaMask recommends a self-custody wallet" do
    assert_equal "self_custody", Finance::InstitutionDomain.find("metamask")["crypto_kind"]
  end

  test "every seeded institution has a stable, unique id" do
    ids = Finance::InstitutionDomain.all.map { |i| i["id"] }
    assert_equal ids.uniq, ids
  end
end
