require "test_helper"

# The deterministic engine against reference values produced by an independent implementation
# (packages/tax-knowledge/fixtures/reference_calculator.py) from the same official figures.
class Tax::CalculatorTest < ActiveSupport::TestCase
  CASES = JSON.parse(File.read(Rails.root.join("packages/tax-knowledge/fixtures/calculation-cases.json"))).fetch("cases")

  CASES.each do |c|
    test "reference case: #{c["name"]}" do
      pack = Tax::Knowledge.rule_pack_for("US", c["year"])
      result = Tax::Calculator.new(pack).compute(filing_status: c["filing_status"], wages: BigDecimal(c.fetch("wages", "0")), se_net: BigDecimal(c.fetch("self_employment_net", "0")))
      c["expected"].each do |key, expected|
        actual = result.fetch(key)
        assert_equal expected, actual.nil? ? "0.00" : Tax::Money.to_s(actual), "#{c["name"]}: #{key}"
      end
    end
  end

  test "every rule pack is sourced, versioned and only verified packs calculate" do
    packs = Tax::Knowledge.rule_packs
    assert packs.any?
    packs.each do |pack|
      assert pack.sources.all? { |source| source["url"].start_with?("https://") && source["retrieved_on"].present? }, pack.id
      assert pack.version.present?
      assert pack.effective_from <= pack.effective_to
      assert_equal "not_professionally_reviewed", pack.review_status, "no pack claims a professional review that did not happen"
    end
    assert_nil Tax::Knowledge.rule_pack_for("GB", 2025), "knowledge-only jurisdictions never calculate"
    assert_nil Tax::Knowledge.rule_pack_for("US", 2019), "years without a verified pack never calculate"
  end

  test "effective-date change: the same income is taxed with each year's own figures" do
    a = Tax::Calculator.new(Tax::Knowledge.rule_pack_for("US", 2025)).compute(filing_status: "single", wages: BigDecimal("60000"))
    b = Tax::Calculator.new(Tax::Knowledge.rule_pack_for("US", 2026)).compute(filing_status: "single", wages: BigDecimal("60000"))
    refute_equal a["total_tax"], b["total_tax"]
    assert_equal BigDecimal("15750"), a["standard_deduction"]
    assert_equal BigDecimal("16100"), b["standard_deduction"]
  end

  test "an unknown filing status is refused, never defaulted" do
    assert_raises(Tax::Calculator::Unsupported) { Tax::Calculator.new(Tax::Knowledge.rule_pack_for("US", 2025)).compute(filing_status: "qualifying_surviving_spouse", wages: BigDecimal("1")) }
  end

  test "every step names its official source when it applies a rule parameter" do
    calculator = Tax::Calculator.new(Tax::Knowledge.rule_pack_for("US", 2025))
    calculator.compute(filing_status: "single", wages: BigDecimal("50000"), se_net: BigDecimal("10000"))
    sourced = calculator.steps.select { |step| %w[income_tax standard_deduction self_employment_tax].include?(step.code) }
    assert_equal 3, sourced.length
    assert sourced.all? { |step| step.source_url&.start_with?("https://www.irs.gov") || step.source_url&.start_with?("https://www.govinfo.gov") }
  end

  test "money parsing is decimal and refuses junk" do
    assert_equal BigDecimal("1234.5"), Tax::Money.parse("$1,234.50")
    assert_nil Tax::Money.parse("12abc")
    assert_nil Tax::Money.parse("1e9")
    assert_equal "0.10", Tax::Money.to_s(BigDecimal("0.1"))
    assert_equal "2.01", Tax::Money.to_s(BigDecimal("2.005"))
  end
end
