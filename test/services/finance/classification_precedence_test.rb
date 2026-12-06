require "test_helper"
require_relative "../../support/billie_method_stub"

# The server side of the shared classification-precedence fixture (packages/finance-core/fixtures/
# classification-precedence-cases.json; the desktop runs the same cases). Knowledge rules stand in for the approved
# rules Finance::Knowledge.active_rules assembles (personal KnowledgeRevision heads and published public rules).
class ClassificationPrecedenceTest < ActiveSupport::TestCase
  include BillieMethodStub

  CASES = JSON.parse(Rails.root.join("packages/finance-core/fixtures/classification-precedence-cases.json").read).fetch("cases")

  setup { @user = create(:onboarded_user) }

  CASES.each do |c|
    test c["name"] do
      tree = Finance::CategoryTree.new(@user)
      c.fetch("merchant_rules", []).each { |r| @user.finance_merchant_rules.create!(merchant_key: r["merchant_key"], income: r["income"], category: r["category"]) }
      rules = c["knowledge"].reject { |r| r["expired"] }.to_h do |r|
        [r["merchant"], {name: tree.name_for_key(r["key"]), source: r["source"] || "public", override: r["override"] == true}]
      end
      stub_method(Finance::Knowledge, :active_rules, ->(*) { rules }) do
        result = Finance::Categorizer.new(user: @user).categorize(c["description"], BigDecimal(c["amount"].to_s))
        expected = c["category"] || (c["key"] ? tree.name_for_key(c["key"]) : Finance::Transaction::UNCATEGORIZED)
        assert_equal expected, result
      end
    end
  end
end
