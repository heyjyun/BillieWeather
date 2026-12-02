require "test_helper"

class Finance::Financing::AprTest < ActiveSupport::TestCase
  Apr = Finance::Financing::Apr

  test "reference mortgage APR equals its note rate within cent-rounding" do
    payments = Array.new(359, BigDecimal("1199.10")) + [ BigDecimal("1200.14") ]
    assert_in_delta 6.0, Apr.estimate(net_proceeds: 200_000, payments:, periods_per_year: 12).to_f, 0.0005
  end

  test "nil when payments total less than proceeds or inputs are degenerate" do
    assert_nil Apr.estimate(net_proceeds: 100, payments: [ 50, 40 ], periods_per_year: 12)
    assert_nil Apr.estimate(net_proceeds: 0, payments: [ 50 ], periods_per_year: 12)
    assert_nil Apr.estimate(net_proceeds: 100, payments: [], periods_per_year: 12)
    assert_equal BigDecimal("0"), Apr.estimate(net_proceeds: 100, payments: [ 50, 50 ], periods_per_year: 12)
  end

  test "single period: 100 now, 101 in one month -> 12%" do
    assert_equal BigDecimal("12"), Apr.estimate(net_proceeds: 100, payments: [ 101 ], periods_per_year: 12)
  end
end
