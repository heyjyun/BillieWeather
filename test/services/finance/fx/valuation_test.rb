require "test_helper"

class Finance::Fx::ValuationTest < ActiveSupport::TestCase
  Fx = Finance::Fx
  setup do
    @data = JSON.parse(Rails.root.join("packages/finance-core/fixtures/fx.json").read, symbolize_names: true)
    @args = @data.except(:cases).merge(rates: @data[:rates].stringify_keys)
    @sheet = Fx::Snapshot.new(**@args)
    @value = Fx::Valuation.new(snapshot: @sheet, on: @sheet.effective_on)
  end

  test "matches the native fixed-point contract, including missing amounts and currency-specific ties" do
    @data[:cases].each do |amount, from, to, expected|
      actual = @value.convert(amount: amount, from: from, to: to)
      if expected.nil?
        assert_nil actual[:converted_amount]
      else
        assert_equal expected, actual[:converted_amount], [amount, from, to].inspect
      end
    end
    assert_raises(ArgumentError) { @value.convert(amount: 0.1, from: "USD", to: "EUR") }
  end

  test "settled, confirmed and day-specific references have explicit precedence and direction" do
    args = {amount: "100", from: "EUR", to: "USD"}
    quote = {from: "EUR", to: "USD", rate: "1.31", source: "receipt", on: @sheet.effective_on}
    confirmed = quote.merge(rate: "1.30", source: "user")
    assert_equal "131.00", @value.convert(**args, settlement: quote, confirmed: confirmed)[:converted_amount]
    cross = @value.convert(amount: "100", from: "EUR", to: "CNY", settlement: quote)
    assert_equal ["943.20", "settlement_and_reference", @sheet.id], cross.values_at(:converted_amount, :rate_type, :snapshot_id)
    assert_equal "receipt", cross.dig(:transaction_rate, :source)
    assert_equal "130.00", @value.convert(**args, confirmed: confirmed)[:converted_amount]
    assert_equal "125.00", @value.convert(**args, settlement: quote.merge(to: "CAD"))[:converted_amount]
    assert_nil @value.convert(**args, settlement: quote.merge(on: "2030-01-01"))[:converted_amount]
    assert_nil Fx::Valuation.new(snapshot: @sheet, on: @sheet.effective_on - 1).convert(**args)[:converted_amount]
    assert_includes Fx::Valuation.new(snapshot: @sheet, on: @sheet.effective_on + 7).convert(**args)[:warnings], "stale_reference"
  end

  test "an original multi-balance account and debt are valued separately before rounding" do
    holdings = [{account: "bank", amount: "7.20", currency: "CNY", liability: false},
      {account: "bank", amount: "2.44", currency: "EUR", liability: false},
      {account: "card", amount: "-1.50", currency: "USD", liability: true}]
    result = @value.position(holdings: holdings, to: "USD")
    assert_equal({assets: "4.05", liabilities: "1.50", net_worth: "2.55"}, result[:totals])
    assert_equal "2.04", @value.position(holdings: holdings, to: "EUR").dig(:totals, :net_worth)
    partial = @value.position(holdings: holdings + [{account: "unknown", currency: nil, amount: "100", liability: false}], to: "USD")
    assert_nil partial[:totals]
    assert_equal 1, partial[:missing]
    assert_equal result[:totals], partial[:known_totals]
  end

  test "valuation change reconciles at displayed precision without recording ledger activity" do
    original = Fx::Snapshot.new(**@args.merge(rates: @args[:rates].merge("CNY" => "7.0")))
    change = Fx::Valuation.change(opening: "100000", closing: "100720", currency: "CNY", to: "USD",
      opening_valuation: Fx::Valuation.new(snapshot: original, on: original.effective_on), closing_valuation: @value)
    assert_equal ["-396.82", "100.00", "-296.82"], change.values_at(:fx_change, :balance_change, :total_change)
  end

  test "canonical snapshot id ignores fetch time and decimal spelling" do
    assert_equal @sheet.id, Fx::Snapshot.new(**@args.merge(fetched_at: "2024-05-12T06:00:00Z", rates: @args[:rates].merge("EUR" => "0.800"))).id
    assert_raises(ArgumentError) { Fx::Snapshot.new(**@args.merge(rates: {"EUR" => "0"})) }
    assert_raises(ArgumentError) { Fx::Snapshot.new(**@args.merge(effective_on: "2027-02-01")) }
  end
end
