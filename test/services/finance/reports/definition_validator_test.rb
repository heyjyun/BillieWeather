require "test_helper"

# Finance::Reports::DefinitionValidator must agree with packages/reporting/src/studio/validate.ts on every
# shared fixture (packages/reporting/fixtures/validation/cases.json; the Vitest twin is
# packages/reporting/test/studio/validation-parity.test.ts).
class Finance::Reports::DefinitionValidatorTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(Rails.root.join("packages/reporting/fixtures/validation/cases.json").read)

  FIXTURE.fetch("cases").each do |c|
    test "parity: #{c["name"]}" do
      assert_equal c["expected"], Finance::Reports::DefinitionValidator.call(c["definition"]).as_json
    end
  end

  test "every system template validates in Ruby too" do
    Finance::Reports::Registry.templates.each do |entry|
      result = Finance::Reports::DefinitionValidator.call(entry["definition"])
      assert result.ok?, "#{entry["id"]}: #{result.as_json}"
      assert Finance::Reports::DefinitionValidator.valid?(Finance::Reports::Registry.definition_from_template(entry["id"]))
    end
  end

  test "symbol keys and integral floats are accepted like their JSON forms; it never raises" do
    definition = Finance::Reports::Registry.definition_from_template("spending_breakdown").deep_symbolize_keys
    assert Finance::Reports::DefinitionValidator.valid?(definition)
    weird = {"schema" => "billie-report/1", "title" => "x", "period" => {"preset" => "last_month"}, "comparison" => "none", "currency" => "base", "filters" => [],
             "blocks" => [{"id" => "c", "type" => "chart", "query" => {"metrics" => "total_spending", "dimensions" => 3}, "visualization" => {"type" => "bar"}}]}
    result = Finance::Reports::DefinitionValidator.call(weird)
    refute result.ok?
    assert_includes result.codes, "invalid_metrics"
    refute Finance::Reports::DefinitionValidator.valid?(nil)
  end

  test "the registry reads the shared JSON files" do
    assert_equal 20, Finance::Reports::Registry.visualizations.length
    assert_equal "money", Finance::Reports::Registry.metric("total_spending")["unit"]
    assert_nil Finance::Reports::Registry.metric(nil)
    assert Finance::Reports::Registry.lexicon["metrics"].key?("total_spending")
    ids = Finance::Reports::Registry.available_templates([]).map { |t| t["id"] }
    assert_includes ids, "general_financial_report"
    refute_includes ids, "budget_vs_actual"
    assert Finance::Reports::Registry.templates.frozen?
  end
end
