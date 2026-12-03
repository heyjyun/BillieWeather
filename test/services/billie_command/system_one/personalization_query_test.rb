require "test_helper"

class PersonalizationQueryTest < ActiveSupport::TestCase
  test "lookup with no confirmed account aliases does not query bank accounts" do
    user = create(:onboarded_user)
    BillieCommand::Preference.create!(user: user, kind: "account_alias", key: "suggested", value: "123",
      status: "suggested", provenance: "inferred")
    prefs = BillieCommand::SystemOne::Personalization.new(user)
    assert_no_queries_match(/\bfinance_bank_accounts\b/i) do
      assert_equal({}, prefs.account_aliases)
    end
  end
end
