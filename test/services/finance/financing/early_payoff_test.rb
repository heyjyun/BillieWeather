require "test_helper"

class Finance::Financing::EarlyPayoffTest < ActiveSupport::TestCase
  E = Finance::Financing::EarlyPayoff

  test "extra 100 per month on the 200,000 / 6% / 360 reference loan" do
    result = E.compare(principal: 200_000, annual_rate: 6, frequency: :monthly, periods: 360,
                       first_payment_on: Date.new(2027, 1, 1), extra_recurring: 100, prepayment_penalty_percent: 1)
    value = result.value
    # Baseline 231,677.04 vs 182,538.19 with extra (independent decimal check) -> 49,138.85 saved
    assert_equal BigDecimal("49138.85"), value.interest_saved
    assert_equal 65, value.periods_saved # 360 -> 295
    assert_equal Date.new(2056, 12, 1), value.baseline_payoff_date
    assert_equal Date.new(2051, 7, 1), value.new_payoff_date
    assert_equal value.scenario.totals.total_extra_principal, value.prepaid_principal
    assert_equal (value.prepaid_principal * BigDecimal("0.01")).round(2, :half_up), value.penalty_cost
    assert_equal value.interest_saved - value.penalty_cost, value.net_savings
  end

  test "no penalty percent -> penalty nil and net equals interest saved" do
    value = E.compare(principal: 10_000, annual_rate: 12, frequency: :monthly, periods: 12,
                      first_payment_on: Date.new(2027, 1, 1), extra_one_time: { 1 => 5000 }).value
    assert_nil value.penalty_cost
    assert_equal value.interest_saved, value.net_savings
    assert value.periods_saved.positive?
  end

  test "passes through incomplete results" do
    result = E.compare(principal: 10_000, annual_rate: nil, frequency: :monthly, periods: 12, first_payment_on: Date.new(2027, 1, 1))
    assert_equal [ :annual_rate ], result.missing
  end
end
