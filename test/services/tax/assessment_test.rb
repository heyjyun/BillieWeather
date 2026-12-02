require "test_helper"

class Tax::AssessmentTest < ActiveSupport::TestCase
  def profile_with(facts, year: 2025)
    workspace = Tax::Workspace.blank
    profile = Tax::Profile.new(workspace, tax_year: year)
    facts.each { |key, value| profile.set!(key, value, source: "user_input", year_scope: key.start_with?("residency") ? :all : :year) }
    profile
  end

  test "no jurisdiction: incomplete, nothing calculated, unknown is not zero" do
    result = Tax::Assessment.new(profile_with({})).call
    assert_equal "incomplete", result["status"]
    assert_equal ["residency.country"], result["missing"]
    assert_empty result["results"]
  end

  test "knowledge-only jurisdiction: unsupported with the official authority, no numbers" do
    result = Tax::Assessment.new(profile_with({"residency.country" => "GB"})).call
    assert_equal "unsupported", result["status"]
    assert_equal "https://www.gov.uk/government/organisations/hm-revenue-customs", result.dig("authority", "authority_url")
    assert_empty result["results"]
  end

  test "missing filing status or income amounts: incomplete, listing exactly what is missing" do
    result = Tax::Assessment.new(profile_with({"residency.country" => "US", "income.employment" => true, "income.self_employment" => false})).call
    assert_equal "incomplete", result["status"]
    assert_equal %w[filing.status income.employment.annual_amount], result["missing"].sort
  end

  test "confirmed facts produce a reproducible estimate with sources, assumptions and a payment position" do
    profile = profile_with({"residency.country" => "US", "filing.status" => "single", "income.employment" => true,
      "income.employment.annual_amount" => "60000", "income.self_employment" => false, "income.employment.withholding_ytd" => "4000"})
    result = Tax::Assessment.new(profile, today: Date.new(2025, 6, 1)).call
    assert_equal "estimate", result["status"]
    assert_equal "5071.50", result.dig("results", "total_tax")
    assert_equal "1071.50", result.dig("position", "remaining")
    assert_equal({"id" => "us.federal.individual.2025", "version" => "2025.1"}, result["rule_pack"])
    assert_includes result["assumptions"], "standard_deduction_used"
    assert_includes result["not_calculated"], "state_and_local_income_tax"
    assert_equal %w[2025-06-16 2025-09-15 2026-01-15], result.dig("position", "estimated_payments", "upcoming")
    assert_equal Tax::Assessment.new(profile, today: Date.new(2025, 6, 1)).call.except("computed_at"), result.except("computed_at"), "deterministic"
  end

  test "situations outside coverage are flagged for professional review" do
    profile = profile_with({"residency.country" => "US", "income.foreign" => true, "residency.changed_this_year" => true})
    assert_equal %w[foreign_income residency_change], Tax::Assessment.new(profile).call["review_reasons"]
  end

  test "scenario overrides change only the overridden inputs" do
    profile = profile_with({"residency.country" => "US", "filing.status" => "single", "income.employment" => true,
      "income.employment.annual_amount" => "60000", "income.self_employment" => false})
    base = Tax::Assessment.new(profile).call
    more = Tax::Assessment.new(profile, overrides: {"se_net" => "10000"}).call
    assert_operator BigDecimal(more.dig("results", "total_tax")), :>, BigDecimal(base.dig("results", "total_tax"))
    assert_equal "scenario", more.dig("inputs", "se_net", "status")
  end
end
