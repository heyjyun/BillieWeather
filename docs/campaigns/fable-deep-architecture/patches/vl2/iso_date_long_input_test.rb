# Verification lead vl2: regression check for 03f9ba9e (Finance::IsoDate, PWA-005).
# Date.iso8601 raises a plain ArgumentError ("string length (N) exceeds the limit 128") for long input, which is not a
# Date::Error. The replaced `rescue` (StandardError) caught it; IsoDate rescues only Date::Error and TypeError.
# Copy to test/vl2/ in an export and run: TEST_ENV_NUMBER=<tag> RAILS_ENV=test bundle exec ruby -Itest test/vl2/iso_date_long_input_test.rb
require "test_helper"

class Vl2IsoDateLongInputTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  LONG = "2026-12-10" + ("0" * 200)

  test "IsoDate.parse answers nil, not an exception, for an over-long string" do
    assert_nil Finance::IsoDate.parse(LONG)
  end

  test "Finance::Domain.entry_problems reports date_invalid for an over-long date instead of raising" do
    problems = Finance::Domain.entry_problems(kind: "expense", amount: "1.00", occurred_on: LONG, account_id: 1)
    assert_includes problems, "date_invalid"
  end

  test "the budgets page with an over-long ?on= falls back to today instead of a 500" do
    sign_in create(:onboarded_user)
    get finance_budgets_path, params: {on: LONG}
    assert_operator response.status, :<, 500, "budgets?on=<long> answered #{response.status}"
  end
end
