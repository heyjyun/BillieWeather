require "test_helper"

class Finance::Financing::InstallmentsTest < ActiveSupport::TestCase
  I = Finance::Financing::Installments
  FIRST = Date.new(2027, 1, 1)

  test "zero-interest plan puts remainder cents on the last installment" do
    value = I.plan(amount: 100, count: 3, frequency: :monthly, first_on: FIRST).value
    assert_equal [ "33.33", "33.33", "33.34" ], value.installments.map { |i| i.total.to_s("F") }
    assert_equal BigDecimal("100"), value.total_paid
    assert_equal BigDecimal("0"), value.estimated_apr
    assert_equal [ FIRST, Date.new(2027, 2, 1), Date.new(2027, 3, 1) ], value.installments.map(&:date)
  end

  test "biweekly four-payment plan" do
    value = I.plan(amount: "199.99", count: 4, frequency: :biweekly, first_on: FIRST).value
    assert_equal [ "49.99", "49.99", "49.99", "50.02" ], value.installments.map { |i| i.principal.to_s("F") }
    assert_equal Date.new(2027, 2, 12), value.installments.last.date
  end

  test "fixed fee per period on a zero-rate plan has a positive estimated APR" do
    value = I.plan(amount: 1200, count: 12, frequency: :monthly, first_on: FIRST, fixed_fee_per_period: 10).value
    assert value.installments.all? { |i| i.total == BigDecimal("110") }
    assert_equal BigDecimal("120"), value.total_fees
    assert_equal BigDecimal("1320"), value.total_paid
    # IRR: 110 * a(12, i) = 1,200 -> i = 1.49767%/month -> 17.9720% (independent bisection)
    assert_in_delta 17.9720, value.estimated_apr.to_f, 0.0002
  end

  test "upfront fee reduces net proceeds for the APR" do
    value = I.plan(amount: 1200, count: 12, frequency: :monthly, first_on: FIRST, upfront_fee: 50).value
    assert_equal BigDecimal("50"), value.total_fees
    assert_equal BigDecimal("1250"), value.total_paid
    # 100 * a(12, i) = 1,150 -> 7.9310%
    assert_in_delta 7.9310, value.estimated_apr.to_f, 0.0002
  end

  test "interest-bearing plan uses the amortization split and APR equals the note rate" do
    value = I.plan(amount: 10_000, count: 12, frequency: :monthly, first_on: FIRST, annual_rate: 12).value
    assert_equal BigDecimal("888.49"), value.installments.first.total
    assert_equal BigDecimal("888.47"), value.installments.last.total
    assert_equal BigDecimal("661.86"), value.total_interest
    assert_in_delta 12.0, value.estimated_apr.to_f, 0.001
  end

  test "incomplete and unsupported" do
    assert_equal [ :amount, :first_on ], I.plan(amount: nil, count: 3, frequency: :monthly, first_on: nil).missing
    assert_equal :non_positive_count, I.plan(amount: 10, count: 0, frequency: :monthly, first_on: FIRST).reason
    assert_equal :upfront_fee_exceeds_amount, I.plan(amount: 10, count: 1, frequency: :monthly, first_on: FIRST, upfront_fee: 10).reason
  end
end
