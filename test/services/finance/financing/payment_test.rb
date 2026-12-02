require "test_helper"

class Finance::Financing::PaymentTest < ActiveSupport::TestCase
  P = Finance::Financing::Payment

  test "standard 30-year mortgage reference: 200,000 at 6% for 360 months -> 1,199.10" do
    result = P.level(principal: 200_000, annual_rate: "6", periods: 360, frequency: :monthly)
    assert result.ok?
    assert_equal BigDecimal("1199.10"), result.value.payment
    assert_in_delta 1199.1010503, result.value.exact_payment.to_f, 1e-6
    assert_kind_of BigDecimal, result.value.payment
  end

  test "textbook: 10,000 at 12% (1%/month) for 12 months -> 888.49" do
    assert_equal BigDecimal("888.49"),
                 P.level(principal: "10000", annual_rate: "12", periods: 12, frequency: :monthly).value.payment
  end

  test "zero rate is principal / periods" do
    assert_equal BigDecimal("100"), P.level(principal: 1200, annual_rate: 0, periods: 12, frequency: :monthly).value.payment
    assert_equal BigDecimal("333.33"), P.level(principal: 1000, annual_rate: 0, periods: 3, frequency: :monthly).value.payment
  end

  test "balloon subtracts its present value" do
    # (100,000 - 50,000 / 1.005^60) * 0.005 / (1 - 1.005^-60) = 1,216.64 (independent decimal check)
    assert_equal BigDecimal("1216.64"),
                 P.level(principal: 100_000, annual_rate: 6, periods: 60, frequency: :monthly, balloon: 50_000).value.payment
    # Balloon equal to principal -> interest-only payment 100,000 * 0.005
    assert_equal BigDecimal("500.00"),
                 P.level(principal: 100_000, annual_rate: 6, periods: 60, frequency: :monthly, balloon: 100_000).value.payment
  end

  test "incomplete and unsupported" do
    result = P.level(principal: nil, annual_rate: 6, periods: nil, frequency: :monthly)
    assert result.incomplete?
    assert_equal [ :principal, :periods ], result.missing
    assert_equal :unknown_frequency, P.level(principal: 1, annual_rate: 6, periods: 1, frequency: :daily).reason
    assert_equal :negative_rate, P.level(principal: 1, annual_rate: -1, periods: 1, frequency: :monthly).reason
    assert_equal :invalid_number, P.level(principal: "abc", annual_rate: 6, periods: 1, frequency: :monthly).reason
    assert_equal :invalid_balloon, P.level(principal: 10, annual_rate: 6, periods: 1, frequency: :monthly, balloon: 11).reason
  end
end
