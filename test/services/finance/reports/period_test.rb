require "test_helper"

# Finance::Reports::Period mirrors packages/reporting/src/studio/period.ts; both run the same fixture.
class Finance::Reports::PeriodTest < ActiveSupport::TestCase
  P = Finance::Reports::Period
  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/reporting/fixtures/parity/periods.json")))

  # Minitest 6 refuses assert_equal(nil, ...); the fixtures legitimately expect nil (open start, missing amount).
  def assert_value(expected, actual, message = nil)
    expected.nil? ? assert_nil(actual, message) : assert_equal(expected, actual, message)
  end

  FIXTURE.fetch("cases").each do |c|
    test "#{c.dig("period", "preset")} on #{c["today"]}" do
      resolved = P.resolve(c["period"], c["today"])
      assert_value c.dig("expected", "start"), resolved.start&.iso8601
      assert_equal c.dig("expected", "end"), resolved.end.iso8601
      [["previous_period", c["previous_period"]], ["previous_year", c["previous_year"]]].each do |kind, expected|
        window = P.comparison(resolved, kind)
        assert_value expected, window && [window.start.iso8601, window.end.iso8601], kind
      end
      assert_nil P.comparison(resolved, "none")
    end
  end

  test "facts window and buckets" do
    assert_equal({start: Date.new(2025, 11, 1), end: Date.new(2026, 11, 30)}, P.facts_window({period: {preset: "last_month"}, comparison: "previous_year"}, "2026-12-03"))
    assert_nil P.facts_window({period: {preset: "all_time"}, comparison: "previous_period"}, "2026-12-03")[:start]
    assert_equal "2026-11-30", P.bucket_key("2026-12-03", "week")
    assert_equal "2026-11-23", P.bucket_key("2026-11-29", "week")
    assert_equal "2026-Q4", P.bucket_key("2026-12-03", "quarter")
    assert_equal "2026-12", P.bucket_key("2026-12-03", "month")
  end
end
