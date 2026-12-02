require "test_helper"

class Finance::Financing::RefinanceTest < ActiveSupport::TestCase
  R = Finance::Financing::Refinance

  def compare(proposed_overrides = {})
    R.compare(current: { balance: 200_000, annual_rate: "6.5", remaining_periods: 300, frequency: :monthly },
              proposed: { annual_rate: 5, periods: 300, closing_costs: 3000, fees: 500 }.merge(proposed_overrides),
              first_payment_on: Date.new(2027, 1, 1))
  end

  test "lower rate: payment difference, totals, savings and break-even" do
    value = compare.value
    assert_equal BigDecimal("1350.41"), value.current_payment
    assert_equal BigDecimal("1169.18"), value.proposed_payment
    assert_equal BigDecimal("181.23"), value.payment_difference
    assert_equal BigDecimal("3500"), value.upfront_costs
    # current: 299 * 1,350.41 + 1,353.70 = 405,126.29; proposed: 299 * 1,169.18 + 1,169.20 + 3,500 = 354,254.02
    assert_equal BigDecimal("405126.29"), value.current_total_cost
    assert_equal BigDecimal("354254.02"), value.proposed_total_cost
    assert_equal BigDecimal("50872.27"), value.lifetime_savings
    assert_equal 20, value.break_even_periods # ceil(3,500 / 181.23 = 19.31)
  end

  test "no per-period saving -> break-even nil; longer term can cost more over life" do
    value = compare(annual_rate: "6.5", periods: 360).value
    assert value.payment_difference.positive? # longer term lowers the payment...
    assert value.lifetime_savings.negative?   # ...but costs more overall
    assert_nil compare(annual_rate: 8).value.break_even_periods
  end

  test "no upfront costs and a saving -> break-even 0" do
    assert_equal 0, compare(closing_costs: 0, fees: 0).value.break_even_periods
  end

  test "incomplete" do
    result = R.compare(current: { balance: 1000, annual_rate: 5, frequency: :monthly }, proposed: { annual_rate: 4 },
                       first_payment_on: nil)
    assert_equal [ :current_remaining_periods, :proposed_periods, :first_payment_on ], result.missing
  end
end
