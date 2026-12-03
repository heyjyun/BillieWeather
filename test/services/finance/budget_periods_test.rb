require "test_helper"

# Shared with packages/finance-core/test/budgetPeriods.test.ts: both replay budget-periods.json.
class Finance::BudgetPeriodsTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/finance-core/fixtures/budget-periods.json")))
  P = Finance::BudgetPeriods

  def iso(window) = window && {"from" => window[:from].iso8601, "to" => window[:to]&.iso8601}

  test "window cases match the TypeScript fixture" do
    FIXTURE["cases"].each do |c|
      actual = iso(P.window(Date.iso8601(c["on"]), c["config"]))
      c["expected"].nil? ? assert_nil(actual, c["name"]) : assert_equal(c["expected"], actual, c["name"])
    end
  end

  test "windows_between cases match the TypeScript fixture" do
    FIXTURE["windowsBetween"].each do |c|
      assert_equal c["expected"], P.windows_between(c["from"], c["to"], c["config"]).map { |w| [w[:from].iso8601, w[:to].iso8601] }, c["name"]
    end
  end

  test "local dates in the user's time zone match the TypeScript fixture" do
    FIXTURE["localDates"].each do |c|
      assert_equal Date.iso8601(c["expected"]), P.local_date(c["instant"], c["timeZone"]), "#{c["instant"]} #{c["timeZone"]}"
    end
  end

  test "legacy month and year windows equal Domain.period_bounds for three years and several month starts" do
    (Date.new(2026, 1, 1)..Date.new(2028, 12, 31)).each do |day|
      [1, 10, 28].each do |start|
        from, to = Finance::Domain.period_bounds(day, "month", start)
        assert_equal({from: from, to: to}, P.window(day, P.from_legacy("month", start)))
      end
      from, to = Finance::Domain.period_bounds(day, "year")
      assert_equal({from: from, to: to}, P.window(day, P.from_legacy("year")))
    end
  end

  test "recurring windows tile without gaps for every recurring kind" do
    [{kind: "daily"}, {kind: "weekly", week_start_day: 0}, {kind: "biweekly", anchor_date: "2026-02-27"}, {kind: "month", month_start_day: 15},
      {kind: "quarter", fiscal_year_start_month: 10}, {kind: "year", fiscal_year_start_month: 4}].each do |config|
      window = P.window(Date.new(2026, 1, 1), config)
      40.times do
        following = P.next_window(window, config)
        assert_equal window[:to] + 1, following[:from], config.inspect
        assert_equal window, P.previous_window(following, config)
        window = following
      end
    end
  end

  test "period problems use the TypeScript codes and accept camelCase or snake_case" do
    assert_equal [], P.problems({"kind" => "month"})
    assert_equal ["kind_invalid"], P.problems({kind: "fortnight"})
    assert_equal %w[starts_on_required ends_on_required], P.problems({kind: "custom_range"})
    assert_equal ["ends_before_starts"], P.problems({"kind" => "custom_range", "startsOn" => "2026-12-20", "endsOn" => "2026-12-01"})
    assert_equal ["date_invalid"], P.problems({kind: "one_time", starts_on: "2026-02-30"})
    assert_equal ["month_start_day_invalid"], P.problems({kind: "month", monthStartDay: 29})
    assert_equal ["week_start_day_invalid"], P.problems({kind: "weekly", week_start_day: 7})
    assert_equal ["fiscal_start_invalid"], P.problems({kind: "year", fiscal_year_start_month: 13})
    assert_equal({"kind" => "custom_range", "starts_on" => "2026-12-20", "ends_on" => "2027-01-04"}, P.dump({"kind" => "custom_range", "startsOn" => "2026-12-20", "endsOn" => "2027-01-04"}))
  end

  test "elapsed days and ratio" do
    window = {from: Date.new(2026, 12, 1), to: Date.new(2026, 12, 31)}
    assert_equal 0, P.elapsed_days(window, Date.new(2026, 11, 30))
    assert_equal 16, P.elapsed_days(window, Date.new(2026, 12, 16))
    assert_equal 31, P.elapsed_days(window, Date.new(2027, 1, 10))
    assert_equal Rational(1), P.elapsed_ratio(window, Date.new(2026, 12, 31))
    assert_nil P.elapsed_ratio({from: Date.new(2026, 12, 1), to: nil}, Date.new(2026, 12, 5))
    assert_equal "2026-12-01..open", P.key({from: Date.new(2026, 12, 1), to: nil})
  end

  test "the shared schema lists every period kind and keeps the persisted subset" do
    assert_equal %w[daily weekly biweekly month quarter year custom_range one_time until_goal_reached], Finance::Domain::BUDGET_PERIOD_KINDS
    assert (Finance::Domain::BUDGET_PERIODS - Finance::Domain::BUDGET_PERIOD_KINDS).empty?
  end
end
