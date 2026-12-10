require "test_helper"

class Finance::Receivables::ExactAmountTest < ActiveSupport::TestCase
  E = Finance::Receivables::ExactAmount

  test "parses plain decimals of every accepted type without rounding" do
    assert_equal BigDecimal("1250.5"), E.parse("1250.50", "USD")
    assert_equal BigDecimal("1250.5"), E.parse(" 1250.5 ", "USD")
    assert_equal BigDecimal(7), E.parse(7, "JPY")
    assert_equal BigDecimal("0.4e2"), E.parse(BigDecimal(40), "USD")
    assert_equal BigDecimal("12.34"), E.parse(12.34, "USD")
    assert_equal BigDecimal("-3.5"), E.parse("-3.5", "USD"), "sign is the caller's rule"
    assert_equal BigDecimal("0.5"), E.parse(Rational(1, 2), "USD")
  end

  test "more decimals than the currency or the column holds is 'amount_precision'" do
    [["1.005", "USD"], ["1.5", "JPY"], ["1.234", "KWD"], [BigDecimal("0.001"), "USD"], [1.005, "USD"], [Rational(1, 3), "USD"]].each do |raw, currency|
      assert_equal "amount_precision", assert_raises(ArgumentError) { E.parse(raw, currency) }.message, raw.inspect
      refute E.exact?(raw, currency)
    end
  end

  test "anything that is not a plain finite decimal is 'invalid_amount'" do
    ["1e3", "NaN", "Infinity", "", " ", "1,000", "abc", nil, :five, BigDecimal("NaN"), BigDecimal("-Infinity"), Float::NAN, Float::INFINITY, "1" * 31].each do |raw|
      assert_equal "invalid_amount", assert_raises(ArgumentError) { E.parse(raw, "USD") }.message, raw.inspect
    end
  end

  test "places follow the registry, capped at the column scale" do
    assert_equal 2, E.places("USD")
    assert_equal 0, E.places("JPY")
    assert_equal 2, E.places("KWD")
    assert_equal 2, E.places("ZZZ")
    assert_equal 2, E.places(nil)
  end
end
