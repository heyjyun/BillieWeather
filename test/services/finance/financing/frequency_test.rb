require "test_helper"

class Finance::Financing::FrequencyTest < ActiveSupport::TestCase
  F = Finance::Financing::Frequency

  test "periods per year and periodic rate" do
    assert_equal({ weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12, quarterly: 4, annually: 1 },
                 F::PERIODS_PER_YEAR)
    assert_equal BigDecimal("0.005"), F.fetch(:monthly).periodic_rate("6") # 6 / 100 / 12
    assert_equal BigDecimal("0.001"), F.fetch("weekly").periodic_rate(BigDecimal("5.2")) # 5.2 / 100 / 52
    assert_nil F.fetch(:daily)
    assert_nil F.fetch(nil)
  end

  test "monthly stepping is anchored so the 31st clamps and recovers" do
    dates = F.fetch(:monthly).dates(Date.new(2026, 1, 31), 4)
    assert_equal [ Date.new(2026, 1, 31), Date.new(2026, 2, 28), Date.new(2026, 3, 31), Date.new(2026, 4, 30) ], dates
    assert_equal Date.new(2028, 2, 29), F.fetch(:monthly).date_for(Date.new(2028, 1, 31), 1) # leap year
  end

  test "weekly biweekly quarterly annually" do
    anchor = Date.new(2026, 1, 1)
    assert_equal Date.new(2026, 1, 15), F.fetch(:weekly).date_for(anchor, 2)
    assert_equal Date.new(2026, 1, 29), F.fetch(:biweekly).date_for(anchor, 2)
    assert_equal Date.new(2026, 7, 1), F.fetch(:quarterly).date_for(anchor, 2)
    assert_equal Date.new(2028, 2, 29), F.fetch(:annually).date_for(Date.new(2024, 2, 29), 4)
    assert_equal Date.new(2025, 2, 28), F.fetch(:annually).date_for(Date.new(2024, 2, 29), 1)
  end

  test "semimonthly alternates anchor and anchor + 15 days each month" do
    assert_equal [ Date.new(2026, 1, 1), Date.new(2026, 1, 16), Date.new(2026, 2, 1), Date.new(2026, 2, 16) ],
                 F.fetch(:semimonthly).dates(Date.new(2026, 1, 1), 4)
    # 15th anchor -> 15th & 30th; February's second payment slips to March 2 (Feb 15 + 15 days).
    assert_equal [ Date.new(2026, 1, 15), Date.new(2026, 1, 30), Date.new(2026, 2, 15), Date.new(2026, 3, 2),
                   Date.new(2026, 3, 15) ],
                 F.fetch(:semimonthly).dates(Date.new(2026, 1, 15), 5)
  end
end
