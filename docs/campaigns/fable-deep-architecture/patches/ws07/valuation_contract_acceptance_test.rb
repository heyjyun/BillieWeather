require "test_helper"

# Design probes for CX-D03. Run explicitly in an isolated Rails export.
class ValuationContractAcceptanceTest < ActiveSupport::TestCase
  DAY = Date.new(2026, 11, 20)

  def position(age)
    date = DAY - age
    sheet = Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.8"},
      provider: "Fixture", effective_on: date, fetched_at: date.noon.utc.iso8601)
    Finance::Fx::Valuation.new(snapshot: sheet, on: DAY).position(to: "USD", holdings: [
      {account: "local", currency: "USD", amount: "10", liability: false},
      {account: "foreign", currency: "EUR", amount: "8", liability: false}
    ])
  end

  test "a usable four-day reference carries its stale status to the total" do
    result = position(4)
    assert_equal "20.00", result.dig(:totals, :net_worth)
    assert_equal 1, result[:stale_count]
    assert_equal (DAY - 4).iso8601, result[:oldest_rate_on]
  end

  test "an expired reference leaves an unknown total and a known own-currency subtotal" do
    result = position(400)
    assert_nil result[:totals]
    assert_equal false, result[:complete]
    assert_equal 1, result[:missing]
    assert_equal "10.00", result.dig(:known_totals, :net_worth)
  end
end
