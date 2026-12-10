require "test_helper"

class Finance::IsoDateTest < ActiveSupport::TestCase
  test "parses ISO 8601 dates" do
    assert_equal Date.new(2026, 3, 4), Finance::IsoDate.parse("2026-03-04")
  end

  test "returns nil for blank, malformed or impossible dates and non-strings" do
    [nil, "", "nope", "2026-02-30", 12, [], {}].each { |v| assert_nil Finance::IsoDate.parse(v), v.inspect }
  end

  # Date.iso8601 raises a plain ArgumentError (not Date::Error) for input over 128 characters (VL2-1).
  LONG = "2026-12-10" + ("0" * 200)

  test "an over-long string is nil, not an exception" do
    assert_nil Finance::IsoDate.parse(LONG)
  end

  test "Finance::Domain.entry_problems reports date_invalid for an over-long date" do
    problems = Finance::Domain.entry_problems(kind: "expense", amount: "1.00", occurred_on: LONG, account_id: 1)
    assert_includes problems, "date_invalid"
  end
end

class Finance::IsoDateRequestTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  LONG = Finance::IsoDateTest::LONG

  test "over-long date params never become a 500" do
    sign_in create(:onboarded_user)
    get finance_budgets_path, params: {on: LONG}
    assert_operator response.status, :<, 500, "budgets?on= answered #{response.status}"
    get finance_categories_path, params: {date_from: LONG, date_to: LONG}
    assert_operator response.status, :<, 500, "categories date range answered #{response.status}"
  end
end
