require "test_helper"

class Finance::Financing::VariableRateTest < ActiveSupport::TestCase
  V = Finance::Financing::VariableRate
  FIRST = Date.new(2027, 1, 1)

  test "single-rate path equals the fixed-rate schedule" do
    value = V.schedule(principal: 10_000, periods: 12, frequency: :monthly, first_payment_on: FIRST,
                       rate_path: [ { from_period: 1, annual_rate: 12 } ]).value
    assert_equal BigDecimal("888.49"), value.segments.first.payment
    assert_equal BigDecimal("661.86"), value.totals.total_interest
    assert value.rows.last.ending_principal.zero?
  end

  test "re-amortizes the remaining balance at each rate change" do
    value = V.schedule(principal: 100_000, periods: 12, frequency: :monthly, first_payment_on: FIRST,
                       rate_path: [ { from_period: 7, annual_rate: 6 }, { from_period: 1, annual_rate: 12 } ]).value
    # Months 1-6 at 12%: payment 8,884.88, balance after 6 = 51,492.09.
    # Months 7-12 at 6%: level payment of 51,492.09 over 6 months at 0.5% = 8,732.82 (independent decimal check)
    assert_equal [ BigDecimal("8884.88"), BigDecimal("8732.82") ], value.segments.map(&:payment)
    assert_equal BigDecimal("51492.09"), value.rows[6].beginning_principal
    assert_equal BigDecimal("6"), value.rows[6].annual_rate
    assert_equal BigDecimal("8732.84"), value.rows.last.payment
    assert_equal BigDecimal("5706.22"), value.totals.total_interest
  end

  test "no rate path -> future rates unknown; malformed path unsupported" do
    base = { principal: 1000, periods: 12, frequency: :monthly, first_payment_on: FIRST }
    assert_equal :future_rates_unknown, V.schedule(**base, rate_path: nil).reason
    assert_equal :future_rates_unknown, V.schedule(**base, rate_path: []).reason
    assert_equal :invalid_rate_path, V.schedule(**base, rate_path: [ { from_period: 2, annual_rate: 5 } ]).reason
    assert_equal :invalid_rate_path, V.schedule(**base, rate_path: [ { from_period: 1, annual_rate: -1 } ]).reason
    assert_equal [ :principal ], V.schedule(**base, principal: nil, rate_path: []).missing
  end
end
