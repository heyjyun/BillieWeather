require "test_helper"

class Finance::Financing::AmortizationTest < ActiveSupport::TestCase
  A = Finance::Financing::Amortization
  FIRST = Date.new(2027, 1, 1)

  def schedule(**overrides)
    A.schedule(principal: 200_000, annual_rate: 6, frequency: :monthly, periods: 360, first_payment_on: FIRST, **overrides)
  end

  test "30-year reference schedule: rows, rounding, final adjustment and totals" do
    result = schedule
    assert result.ok?
    value = result.value
    rows = value.rows
    assert_equal BigDecimal("1199.10"), value.scheduled_payment
    assert_equal 360, rows.size

    first = rows.first
    assert_equal FIRST, first.date
    assert_equal BigDecimal("1000.00"), first.interest # 200,000 * 0.005
    assert_equal BigDecimal("199.10"), first.principal
    assert_equal BigDecimal("199800.90"), first.ending_principal
    assert_equal BigDecimal("999.00"), rows[1].interest # 199,800.90 * 0.005 = 999.0045 -> 999.00

    # Payment is rounded down by ~0.00105/month; the shortfall compounds into the last payment.
    assert_equal BigDecimal("1200.14"), rows.last.payment
    assert_equal BigDecimal("0"), rows.last.ending_principal
    assert rows.all? { |row| row.ending_principal >= 0 }
    # total interest = 359 * 1,199.10 + 1,200.14 - 200,000 = 231,677.04
    # (unrounded-payment calculators show 231,676.38; the 0.66 gap is cent rounding)
    assert_equal BigDecimal("231677.04"), value.totals.total_interest
    assert_equal BigDecimal("431677.04"), value.totals.total_paid
    assert_equal BigDecimal("200000"), value.totals.total_principal
    assert_equal Date.new(2056, 12, 1), value.totals.payoff_date
    assert_equal 360, value.totals.periods_used
    rows.each { |row| assert_equal row.beginning_principal - row.principal - row.extra_principal, row.ending_principal }
  end

  test "zero rate splits evenly with the remainder on the last payment" do
    rows = A.schedule(principal: 1000, annual_rate: 0, frequency: :monthly, periods: 3, first_payment_on: FIRST).value.rows
    assert_equal [ "333.33", "333.33", "333.34" ], rows.map { |row| row.payment.to_s("F") }
    assert rows.all? { |row| row.interest.zero? }
  end

  test "given payment without periods runs to payoff" do
    result = A.schedule(principal: 10_000, annual_rate: 12, frequency: :monthly, payment: "888.49", first_payment_on: FIRST)
    assert_equal 12, result.value.totals.periods_used
    # 11 * 888.49 + 888.47 - 10,000 = 661.86
    assert_equal BigDecimal("888.47"), result.value.rows.last.payment
    assert_equal BigDecimal("661.86"), result.value.totals.total_interest
  end

  test "given payment with periods caps the term and sweeps the remainder" do
    result = A.schedule(principal: 10_000, annual_rate: 12, frequency: :monthly, payment: 500, periods: 12, first_payment_on: FIRST)
    rows = result.value.rows
    assert_equal 12, rows.size
    assert_equal BigDecimal("500"), rows[10].payment
    assert rows.last.payment > 4000
    assert rows.last.ending_principal.zero?
  end

  test "payment that does not cover interest is negative amortization" do
    result = A.schedule(principal: 200_000, annual_rate: 6, frequency: :monthly, payment: "999.99", first_payment_on: FIRST)
    assert result.unsupported?
    assert_equal :negative_amortization, result.reason
  end

  test "payment equal to interest never pays off within the cap" do
    result = A.schedule(principal: 200_000, annual_rate: 6, frequency: :monthly, payment: 1000, first_payment_on: FIRST)
    assert_equal :exceeds_max_periods, result.reason
  end

  test "balloon is paid with the final payment" do
    result = A.schedule(principal: 100_000, annual_rate: 6, frequency: :monthly, periods: 60, balloon: 50_000, first_payment_on: FIRST)
    value = result.value
    assert_equal BigDecimal("1216.64"), value.scheduled_payment
    assert_equal BigDecimal("51216.67"), value.rows.last.payment # independent decimal check
    assert value.rows.last.beginning_principal > 50_000
    assert_equal BigDecimal("22998.43"), value.totals.total_interest
  end

  test "interest-only periods then amortization over the rest" do
    result = A.schedule(principal: 120_000, annual_rate: 6, frequency: :monthly, periods: 120, interest_only_periods: 12,
                        first_payment_on: FIRST)
    rows = result.value.rows
    assert_equal BigDecimal("600.00"), rows[0].payment # 120,000 * 0.005
    assert_equal BigDecimal("0"), rows[11].principal
    assert_equal BigDecimal("120000"), rows[11].ending_principal
    assert_equal BigDecimal("1440.69"), rows[12].payment # level payment over the remaining 108 months
    assert_equal 120, rows.size
    assert_equal BigDecimal("42794.51"), result.value.totals.total_interest
    assert_equal :interest_only_exceeds_term,
                 A.schedule(principal: 1, annual_rate: 6, frequency: :monthly, periods: 12, interest_only_periods: 12, first_payment_on: FIRST).reason
  end

  test "extra recurring principal shortens the loan" do
    result = schedule(extra_recurring: 100)
    totals = result.value.totals
    assert_equal 295, totals.periods_used # independent decimal check
    assert_equal BigDecimal("182538.19"), totals.total_interest
    assert_equal BigDecimal("1199.10"), result.value.rows.first.payment
    assert_equal BigDecimal("100"), result.value.rows.first.extra_principal
    assert result.value.rows.last.ending_principal.zero?
    assert_equal BigDecimal("200000"), totals.total_principal + totals.total_extra_principal
  end

  test "one-time extra by date and by period number; extras never overshoot" do
    result = A.schedule(principal: 1000, annual_rate: 0, frequency: :monthly, periods: 10, first_payment_on: FIRST,
                        extra_one_time: { Date.new(2027, 1, 15) => 200, 4 => 5000, Date.new(2030, 1, 1) => 50 })
    rows = result.value.rows
    assert_equal BigDecimal("0"), rows[0].extra_principal
    assert_equal BigDecimal("200"), rows[1].extra_principal # first payment on/after Jan 15 is Feb 1
    # Period 4: balance 500, scheduled 100, extra of 5,000 trimmed to the remaining 400
    assert_equal BigDecimal("400"), rows[3].extra_principal
    assert_equal 4, rows.size
    assert_equal BigDecimal("50"), result.value.unapplied_extra
  end

  test "fees and prepayment penalty enter totals" do
    result = A.schedule(principal: 1200, annual_rate: 0, frequency: :monthly, periods: 12, first_payment_on: FIRST,
                        fees: [ { amount: 5 }, { amount: 25, period: 0 }, { amount: 10, period: 2 } ],
                        extra_one_time: { 1 => 100 }, prepayment_penalty_percent: 2)
    totals = result.value.totals
    assert_equal BigDecimal("15"), result.value.rows[1].fee
    assert_equal 11, totals.periods_used
    assert_equal BigDecimal("90"), totals.total_fees # 11 * 5 + 25 + 10
    assert_equal BigDecimal("2.00"), totals.prepayment_penalty # 2% of 100
    assert_equal BigDecimal("1292.00"), totals.total_paid # 1200 + 90 + 2
  end

  test "incomplete inputs" do
    result = A.schedule(principal: nil, annual_rate: 6, frequency: :monthly, first_payment_on: nil)
    assert result.incomplete?
    assert_equal [ :principal, :first_payment_on, :periods_or_payment ], result.missing
    assert_nil result.value
  end

  test "unsupported inputs" do
    assert_equal :too_many_periods, schedule(periods: 1201).reason
    assert_equal :unknown_frequency, schedule(frequency: :daily).reason
    assert_equal :non_positive_principal, schedule(principal: 0).reason
    assert_equal :invalid_number, schedule(principal: "12,000").reason
    assert_equal :invalid_date, schedule(first_payment_on: "not a date").reason
    assert_equal :balloon_requires_periods,
                 A.schedule(principal: 1000, annual_rate: 6, frequency: :monthly, payment: 100, balloon: 10, first_payment_on: FIRST).reason
  end
end
