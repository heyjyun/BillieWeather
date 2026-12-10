require "test_helper"

class Finance::IsoDateTest < ActiveSupport::TestCase
  test "parses ISO 8601 dates" do
    assert_equal Date.new(2026, 3, 4), Finance::IsoDate.parse("2026-03-04")
  end

  test "returns nil for blank, malformed or impossible dates and non-strings" do
    [nil, "", "nope", "2026-02-30", 12, [], {}].each { |v| assert_nil Finance::IsoDate.parse(v), v.inspect }
  end
end
