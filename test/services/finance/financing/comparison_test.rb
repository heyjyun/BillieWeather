require "test_helper"

class Finance::Financing::ComparisonTest < ActiveSupport::TestCase
  C = Finance::Financing::Comparison

  test "ranks offers by total cost of credit with fees and APR" do
    offers = [
      { name: "Bank A", principal: 10_000, annual_rate: 12, periods: 12, frequency: :monthly },
      { name: "Bank B", principal: 10_000, annual_rate: 10, periods: 12, frequency: :monthly, upfront_fees: 300 },
      { name: "Bank C", principal: 10_000, annual_rate: 0, periods: 12, frequency: :monthly, periodic_fee: 50 }
    ]
    value = C.compare(offers:, first_payment_on: Date.new(2027, 1, 1)).value
    a, b, c = value.offers
    assert_equal BigDecimal("888.49"), a.payment
    assert_equal BigDecimal("661.86"), a.total_cost # interest only, no fees
    assert_in_delta 12.0, a.estimated_apr.to_f, 0.001
    assert_equal BigDecimal("300"), b.total_fees
    assert_equal b.total_interest + 300, b.total_cost
    assert b.estimated_apr > 10 # upfront fee lifts APR above the note rate
    assert_equal BigDecimal("600"), c.total_cost # 12 * 50
    assert_equal BigDecimal("10600"), c.total_paid
    assert_equal [ 2, 0, 1 ].sort_by { |i| value.offers[i].total_cost }, value.ranking
    assert_equal value.ranking.first, value.lowest_total_cost_index
    assert_equal false, value.principals_differ
  end

  test "incomplete offers are reported and excluded from ranking" do
    value = C.compare(offers: [
      { name: "Good", principal: 1000, annual_rate: 5, periods: 10, frequency: :monthly },
      { name: "No term", principal: 2000, annual_rate: 5, frequency: :monthly }
    ]).value
    assert_equal :incomplete, value.offers[1].status
    assert_equal [ :periods ], value.offers[1].missing
    assert_equal [ 0 ], value.ranking
    assert value.principals_differ
  end

  test "no offers is incomplete" do
    assert_equal [ :offers ], C.compare(offers: []).missing
  end
end
