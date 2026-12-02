require "test_helper"

# Finance::Financing::RepaymentSplit: pure split of one actual repayment (no database).
class Finance::Financing::RepaymentSplitTest < ActiveSupport::TestCase
  Terms = Struct.new(:contractual_rate, :payment_frequency, :scheduled_payment, keyword_init: true)
  Split = Finance::Financing::RepaymentSplit

  def terms(rate: "6", frequency: "monthly", scheduled: "1199.10")
    Terms.new(contractual_rate: rate && BigDecimal(rate), payment_frequency: frequency, scheduled_payment: scheduled && BigDecimal(scheduled))
  end

  test "schedule basis: interest from the terms' rate, rest is principal" do
    result = Split.call(terms: terms, owed: "200000", payment: "1199.10", on: Date.new(2027, 1, 1))
    assert result.ok?
    v = result.value
    assert_equal :schedule, v.basis
    assert_equal BigDecimal("1000.00"), v.interest
    assert_equal BigDecimal("199.10"), v.principal
    assert_equal BigDecimal("199800.90"), v.owed_after
    assert_equal BigDecimal(0), v.extra_principal
    refute v.final_payment
    assert_equal Date.new(2027, 1, 1), v.on
  end

  test "stated interest wins over the terms and fees / escrow never reduce principal owed" do
    result = Split.call(terms: terms, owed: "200000", payment: "1500", interest: "990.12", fees: "10", escrow: "300")
    v = result.value
    assert_equal :stated, v.basis
    assert_equal BigDecimal("990.12"), v.interest
    assert_equal BigDecimal("199.88"), v.principal
    assert_equal BigDecimal(1500), v.principal + v.interest + v.fees + v.escrow
  end

  test "missing rate is incomplete: interest is never assumed to be zero" do
    result = Split.call(terms: terms(rate: nil), owed: "200000", payment: "1199.10")
    assert result.incomplete?
    assert_equal [:interest], result.missing
    assert_equal :incomplete, result.value.basis
    assert_nil result.value.interest
    assert_nil result.value.principal

    assert Split.call(terms: nil, owed: "1000", payment: "100").incomplete?
    assert Split.call(terms: terms(frequency: nil), owed: "1000", payment: "100").incomplete?
    assert Split.estimated_interest(terms: nil, owed: "1000").incomplete?
  end

  test "a stated zero rate is a real zero, not a guess" do
    result = Split.call(terms: terms(rate: "0"), owed: "1200", payment: "100")
    assert_equal :schedule, result.value.basis
    assert_equal BigDecimal(0), result.value.interest
    assert_equal BigDecimal(100), result.value.principal
  end

  test "extra payment goes to principal and is reported" do
    result = Split.call(terms: terms, owed: "200000", payment: "1699.10")
    v = result.value
    assert_equal BigDecimal("1000.00"), v.interest
    assert_equal BigDecimal("699.10"), v.principal
    assert_equal BigDecimal("500.00"), v.extra_principal
  end

  test "final payment: principal equals the owed balance, never more" do
    final = Split.call(terms: terms, owed: "1000", payment: "1005")
    assert final.ok?
    assert_equal BigDecimal("5.00"), final.value.interest
    assert_equal BigDecimal(1000), final.value.principal
    assert_equal BigDecimal(0), final.value.owed_after
    assert final.value.final_payment

    over = Split.call(terms: terms, owed: "1000", payment: "1100")
    assert over.unsupported?
    assert_equal :payment_exceeds_balance, over.reason
  end

  test "refusals: parts above the payment, nothing owed, bad numbers, unknown frequency" do
    assert_equal :parts_exceed_payment, Split.call(terms: terms, owed: "200000", payment: "900").reason
    assert_equal :parts_exceed_payment, Split.call(terms: nil, owed: "1000", payment: "50", interest: "40", fees: "20").reason
    assert_equal :nothing_owed, Split.call(terms: terms, owed: "0", payment: "10").reason
    assert_equal :negative_amount, Split.call(terms: terms, owed: "100", payment: "10", interest: "-1").reason
    assert_equal :invalid_number, Split.call(terms: terms, owed: "100", payment: "ten").reason
    assert_equal :unknown_frequency, Split.call(terms: terms(frequency: "fortnightly"), owed: "100", payment: "10").reason
    assert_equal [:owed], Split.call(terms: terms, owed: nil, payment: "10").missing
  end

  test "estimated interest matches the amortization convention for other frequencies" do
    assert_equal BigDecimal("461.54"), Split.estimated_interest(terms: terms(frequency: "biweekly"), owed: "200000").value
    assert_equal BigDecimal("3000.00"), Split.estimated_interest(terms: terms(frequency: "quarterly"), owed: "200000").value
  end
end
