require "test_helper"
require "json"

# Finance::MoneyUnits: exact minor-unit arithmetic, checked against Fx::Registry.fixed over generated values.
# The shared fixture (test/fixtures/files/finance/money_units.json) is generated from the module so a TypeScript test
# can replay it (docs/campaigns/task-01/CURRENCY-PRECISION.md section 6). Regenerate with UPDATE_MONEY_UNITS_FIXTURE=1.
class Finance::MoneyUnitsTest < ActiveSupport::TestCase
  MU = Finance::MoneyUnits
  FIXTURE = Rails.root.join("test/fixtures/files/finance/money_units.json")
  CURRENCIES = Finance::Fx::Registry::UNITS.keys.sort

  # Deterministic values at every scale up to 6 decimals, including exact half cases of every currency's last place.
  def generated_values
    random = Random.new(20261208)
    values = []
    [0, 1, 2, 3, 4, 6].each do |scale|
      200.times do
        digits = random.rand(0..10**random.rand(1..12))
        text = digits.to_s.rjust(scale + 1, "0")
        values << (scale.zero? ? text : "#{text[0...-scale]}.#{text[-scale..]}")
      end
    end
    values += %w[0 0.5 1.5 2.5 0.05 0.005 0.0005 0.125 1.250 1.005 2.675 999999999999.995 0.4 0.6 1.25 1.35 12.345 0.0000005]
    values.uniq.flat_map { |v| [v, "-#{v}"] }.reject { |v| v == "-0" }
  end

  test "places come from the registry and unknown codes raise unless a default is given" do
    assert_equal [0, 2, 3, 3], [MU.places("JPY"), MU.places("USD"), MU.places("KWD"), MU.places("BHD")]
    CURRENCIES.each { |code| assert_equal Finance::Fx::Registry::UNITS.fetch(code), MU.places(code) }
    assert_raises(MU::UnknownCurrency) { MU.places("XYZ") }
    assert_raises(MU::UnknownCurrency) { MU.places(nil) }
    assert_equal 2, MU.places("XYZ", default: 2)
  end

  test "round agrees with Registry.fixed for every currency, negative values and exact halves (half-even)" do
    values = generated_values
    CURRENCIES.each do |code|
      places = MU.places(code)
      values.each do |text|
        expected = Finance::Fx::Registry.fixed(Finance::Fx::Registry.decimal(text), places)
        assert_equal expected, normalize(MU.round(text, code).to_s("F"), places), "#{text} #{code}"
        minor = MU.minor(text, code)
        assert_equal expected, normalize(MU.major(minor, code).to_s("F"), places), "major(minor) #{text} #{code}"
      end
    end
  end

  # BigDecimal#to_s("F") drops trailing zeros ("1.5"); Registry.fixed pads to the places.
  def normalize(text, places)
    sign = text.start_with?("-") ? "-" : ""
    whole, fraction = text.delete_prefix("-").split(".")
    places.zero? ? "#{sign}#{whole}" : "#{sign}#{whole}.#{fraction.to_s.ljust(places, "0")}"
  end

  test "half-even exact cases" do
    assert_equal [2, 2, 4, 0, 0, -2, -2], %w[1.5 2.5 3.5 0.5 -0.5 -1.5 -2.5].map { |v| MU.minor(v, "JPY") }
    assert_equal [1234, 1236, 100, 2, 0], [MU.minor("12.345", "USD"), MU.minor("12.355", "USD"), MU.minor("1.005", "USD"), MU.minor("0.015", "USD"), MU.minor("0.0049", "USD")]
    assert_equal [1234, 1236], [MU.minor("1.2345", "KWD"), MU.minor("1.2355", "KWD")]
    assert_equal BigDecimal("500.00"), MU.round(BigDecimal("500.005"), "USD") # half-even: 500.00; BigDecimal#round(2) would give 500.01
  end

  test "minor and major are inverse for representable amounts and exact at every exponent" do
    { "JPY" => "12345", "USD" => "-12345.67", "KWD" => "-12.345", "BHD" => "0.001", "CLF" => "1.2345" }.each do |code, text|
      minor = MU.minor(text, code)
      assert_kind_of Integer, minor
      assert_equal BigDecimal(text), MU.major(minor, code)
      assert MU.representable?(text, code)
    end
    assert_equal 10**13 * 1000, MU.minor("10000000000000", "KWD") # beyond Float-exact range stays exact
    assert_equal BigDecimal("9007199254740993"), MU.major(9_007_199_254_740_993, "JPY")
  end

  test "representable? and storable?" do
    assert [MU.representable?("1.50", "USD"), MU.representable?("1.250", "KWD"), MU.representable?("100", "JPY")].all?
    refute MU.representable?("1.5", "JPY")
    refute MU.representable?("1.2345", "KWD")
    refute MU.representable?("0.125", "USD")
    assert MU.storable?("1.50", "JPY") # fits numeric(15,2) although JPY has no fraction
    refute MU.storable?("1.234", "KWD")
    assert MU.storable?("1.234", "KWD", scale: 3)
    assert MU.storable?(BigDecimal("12.30"), "USD")
    assert_raises(MU::UnknownCurrency) { MU.storable?("1", "XYZ") }
  end

  test "wire carries minor, exponent and currency for every exponent and refuses a lossy amount" do
    assert_equal({minor: 123_456, exponent: 2, currency: "USD"}, MU.wire("1234.56", "USD"))
    assert_equal({minor: 1000, exponent: 0, currency: "JPY"}, MU.wire(BigDecimal("1000"), "JPY"))
    assert_equal({minor: -1234, exponent: 3, currency: "KWD"}, MU.wire(Rational(-1234, 1000), "KWD"))
    assert_equal({minor: 12_345_678, exponent: 4, currency: "CLF"}, MU.wire("1234.5678", "CLF"))
    assert_raises(MU::Unrepresentable) { MU.wire("1.5", "JPY") }
    assert_equal 2, MU.wire("1.5", "JPY", round: true)[:minor]
  end

  test "floats and malformed input are refused, never approximated" do
    assert_raises(ArgumentError) { MU.minor(0.1, "USD") }
    assert_raises(ArgumentError) { MU.minor("1e3", "USD") }
    assert_raises(ArgumentError) { MU.minor("", "USD") }
    assert_raises(ArgumentError) { MU.minor(BigDecimal("NaN"), "USD") }
    assert_raises(ArgumentError) { MU.minor(nil, "USD") }
    assert_raises(ArgumentError) { MU.major(1.5, "USD") }
  end

  test "the shared fixture matches the module (regenerate with UPDATE_MONEY_UNITS_FIXTURE=1)" do
    cases = %w[JPY USD KWD BHD CLF].flat_map do |code|
      %w[0 1 -1 0.5 1.5 2.5 -2.5 12.345 12.355 1234.56 0.125 1.2345 -0.0005 999999999.995 100000].map do |text|
        r = MU.exact(text)
        {currency: code, amount: text, exponent: MU.places(code), minor: MU.minor(text, code), rounded: MU.round(text, code).to_s("F"),
         representable: MU.representable?(text, code), storable_scale2: MU.storable?(text, code, scale: 2),
         fixed: Finance::Fx::Registry.fixed(r, MU.places(code))}
      end
    end
    document = {"about" => "Generated by Finance::MoneyUnitsTest from Finance::MoneyUnits; half-even; amounts are decimal strings; see docs/campaigns/task-01/CURRENCY-PRECISION.md section 6", "cases" => cases.map(&:stringify_keys)}
    json = JSON.pretty_generate(document) + "\n"
    File.write(FIXTURE, json) if ENV["UPDATE_MONEY_UNITS_FIXTURE"]
    assert_equal json, File.read(FIXTURE)
  end
end
