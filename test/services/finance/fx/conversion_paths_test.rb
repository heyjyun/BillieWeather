require "test_helper"

# PWA-002: currency conversion has several wrappers around Fx::Valuation. They are not unified here
# (cross-subsystem redesign, see docs/campaigns/fable-deep-architecture/workstreams/OOS.md); this file
# pins what each one does when a rate is missing, and guards the rounding bug that was fixed.
# Synthetic rates, no provider is called.
class Finance::Fx::ConversionPathsTest < ActiveSupport::TestCase
  DAY = Date.new(2026, 11, 2)

  setup do
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "JPY" => "149.56", "EUR" => "0.92"},
      provider: "Fixture", effective_on: DAY, fetched_at: Time.utc(2026, 11, 2, 12).iso8601), synchronized_at: Time.now.utc)
  end

  test "receivables convert with the exact rate, not the rate of one rounded unit" do
    converter = Finance::Receivables::Currency.new(to: "USD")
    # 1000 / 149.56 = 6.686... Before the fix, 1 JPY was converted and rounded to 0.01 USD first: 10.00.
    assert_equal BigDecimal("6.69"), converter.convert(1000, from: "JPY", on: DAY)
  end

  test "receivables round to the reporting currency's own minor unit" do
    assert_equal BigDecimal("14957"), Finance::Receivables::Currency.new(to: "JPY").convert(BigDecimal("100.004"), from: "USD", on: DAY)
  end

  test "missing rate: receivables, fixed assets and history return nil; nothing is assumed 1:1" do
    assert_nil Finance::Receivables::Currency.new(to: "USD").convert(10, from: "GBP", on: DAY)
    assert_nil Finance::FixedAssets::Converter.new(on: DAY).convert(BigDecimal(10), "GBP", "USD")
    history = Finance::Fx::History.new.convert(on: DAY, amount: "10", from: "GBP", to: "USD")
    assert_nil history[:converted_amount]
    assert_includes history[:warnings], "missing_rate"
  end

  test "fixed assets keep the exact converted value rounded to the target currency" do
    assert_equal BigDecimal("1496"), Finance::FixedAssets::Converter.new(on: DAY).convert(BigDecimal("10"), "USD", "JPY")
  end
end
