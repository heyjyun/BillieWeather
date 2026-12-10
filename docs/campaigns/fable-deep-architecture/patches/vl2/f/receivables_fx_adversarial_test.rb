require "test_helper"

# VL2-f adversarial checks for eb961d41 (PWA-002). Copy into test/services/finance/fx/ to run.
class Finance::Fx::ReceivablesFxAdversarialTest < ActiveSupport::TestCase
  DAY = Date.new(2026, 11, 2)

  setup do
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD",
      rates: {"USD" => "1", "JPY" => "149.56", "EUR" => "0.92", "KWD" => "0.3075"},
      provider: "Fixture", effective_on: DAY, fetched_at: Time.utc(2026, 11, 2, 12).iso8601), synchronized_at: Time.now.utc)
  end

  test "direction: JPY to USD divides, USD to JPY multiplies, and a round trip is consistent" do
    assert_equal BigDecimal("6.69"), Finance::Receivables::Currency.new(to: "USD").convert(1000, from: "JPY", on: DAY)
    assert_equal BigDecimal("149560"), Finance::Receivables::Currency.new(to: "JPY").convert(1000, from: "USD", on: DAY)
    # EUR -> JPY cross through the USD base: 100 * 149.56 / 0.92 = 16256.52 -> 16257
    assert_equal BigDecimal("16257"), Finance::Receivables::Currency.new(to: "JPY").convert(100, from: "EUR", on: DAY)
  end

  test "small JPY amounts are no longer floored or inflated to a cent per yen" do
    usd = Finance::Receivables::Currency.new(to: "USD")
    assert_equal BigDecimal("0.01"), usd.convert(1, from: "JPY", on: DAY) # 0.00668 rounds up to one cent
    assert_equal BigDecimal("0"), usd.convert(BigDecimal("0.5"), from: "JPY", on: DAY)
    assert_equal BigDecimal("668.63"), usd.convert(100_000, from: "JPY", on: DAY)
  end

  test "negative and zero amounts convert symmetrically" do
    usd = Finance::Receivables::Currency.new(to: "USD")
    assert_equal BigDecimal("-6.69"), usd.convert(-1000, from: "JPY", on: DAY)
    assert_equal BigDecimal("0"), usd.convert(0, from: "JPY", on: DAY)
  end

  test "three-decimal reporting currency keeps three decimals" do
    # 100 USD * 0.3075 = 30.75 KWD; 1 EUR -> 0.3075/0.92 = 0.334239... -> 0.334
    kwd = Finance::Receivables::Currency.new(to: "KWD")
    assert_equal BigDecimal("30.75"), kwd.convert(100, from: "USD", on: DAY)
    assert_equal BigDecimal("0.334"), kwd.convert(1, from: "EUR", on: DAY)
  end

  test "same currency is returned unrounded and unconverted" do
    assert_equal BigDecimal("10.005"), Finance::Receivables::Currency.new(to: "USD").convert("10.005", from: "USD", on: DAY)
  end

  test "a rate dated after the valuation day is not used" do
    assert_nil Finance::Receivables::Currency.new(to: "USD").convert(1000, from: "JPY", on: DAY - 1)
  end

  test "a later valuation day uses the latest earlier sheet" do
    assert_equal BigDecimal("6.69"), Finance::Receivables::Currency.new(to: "USD").convert(1000, from: "JPY", on: DAY + 2)
  end
end
