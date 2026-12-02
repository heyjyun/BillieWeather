require "test_helper"

# The canonical institution registry (packages/finance-core/schema/institutions.json) as Rails reads it: supported
# account types by institution type with per-institution overrides (the same rule as finance-core's
# supportedAccountTypes), and the aliases Billie Command's account-description extractor recognizes.
class InstitutionRegistryTest < ActiveSupport::TestCase
  D = Finance::InstitutionDomain

  test "every institution type has a supported-types list (or nil) and every listed type is a platform account type" do
    assert_equal D::TYPES.sort, D::ACCOUNT_TYPES_BY_INSTITUTION_TYPE.keys.sort
    known = Finance::Domain::ACCOUNT_TYPES
    D::ACCOUNT_TYPES_BY_INSTITUTION_TYPE.each_value { |list| Array(list).each { |type| assert_includes known, type } }
    D.all.each { |i| Array(i["supported_account_types"]).each { |type| assert_includes known, type, i["id"] } }
  end

  test "a default type hint is always a supported type; wallets offer no credit cards; card issuers override" do
    D.all.each { |i| assert D.supports?(i, i["default_account_type_hint"]), i["id"] if i["default_account_type_hint"] }
    assert_equal %w[checking savings credit_card loan], D.supported_account_types(D.find("cmb"))
    refute D.supports?(D.find("alipay"), "credit_card")
    assert_equal %w[credit_card savings], D.supported_account_types(D.find("amex"))
  end

  test "Guangfa, Minsheng and Postal Savings Bank are found by their common names" do
    assert_equal "cgb", D.search("Guangfa").first["id"]
    assert_equal "cmbc", D.search("Minsheng").first["id"]
    assert_equal "psbc", D.search("Postal Savings Bank").first["id"]
  end

  test "Billie Command's extractor reads the same registry: the new names become the institution of a described account" do
    describer = BillieCommand::Intelligence::AccountDescription.new(book_currency: "CNY", locale: "zh-CN", today: "2026-12-02", type_names: {})
    {"我有一张广发信用卡，额度5万" => "cgb", "I have a Minsheng savings account with 1000" => "cmbc", "邮储银行储蓄卡余额2000" => "psbc"}.each do |text, id|
      ops = describer.call(text).first
      institution = ops.map { |op| op.dig("fields", "institution", "value") }.compact.first
      assert_equal D.display_name(D.find(id), locale: "zh-CN"), institution, text
    end
  end
end
