require "test_helper"

class BillieCommand::AcceptanceReportTest < ActiveSupport::TestCase
  test "acceptance uses integer counts at the threshold and requires an observed denominator" do
    report = BillieCommand::Evals::AcceptanceReport
    assert_equal "below_target", report.accuracy(97_999, 100_000, 98)[:status]
    assert_equal "met", report.accuracy(98, 100, 98)[:status]
    assert_equal "unmeasured", report.accuracy(0, 0, 99)[:status]
    counts = {correct: 10, evaluated: 10, unevaluated: 2, wrong_commits: 0, clarified: 10}
    assert_equal "incomplete", report.entity_accuracy(counts)[:status]
    assert_equal "incomplete", report.clarification(counts)[:status]
    assert_equal "below_target", report.clarification(counts.merge(unevaluated: 0, wrong_commits: 1))[:status]
    assert_equal "met", report.clarification(counts.merge(unevaluated: 0))[:status]
    assert_equal "unmeasured", report.clarification(counts.merge(correct: 0, evaluated: 0))[:status]
  end

  test "sealed command results and candidate inventory are published as aggregates only" do
    result = BillieCommand::Evals::AcceptanceReport.run
    assert_equal %i[ambiguous_entity_clarification blocking_gates candidate_entity_inventory command_cases corpus false_mutation_plans first_pass foreign_account_references heldout_entity_accuracy intent release_approved report_version split subject unverified_external_gates], result.keys.sort
    assert_equal "heldout", result[:split]
    assert_operator result.dig(:intent, :evaluated), :>=, result.dig(:first_pass, :evaluated)
    assert_operator result.dig(:first_pass, :evaluated), :>, 0
    assert_operator result.dig(:candidate_entity_inventory, :distinct_cases), :>, 0
    entity = result[:heldout_entity_accuracy]
    assert_operator entity[:evaluated], :>=, 200, "the sealed unambiguous entity cases are measured in the test environment"
    assert_equal 0, entity[:unevaluated]
    assert_equal 99, entity[:target_percent]
    assert_equal((entity[:correct] * 100 >= 99 * entity[:evaluated]) ? "met" : "below_target", entity[:status])
    clarification = result[:ambiguous_entity_clarification]
    assert_operator clarification[:evaluated], :>=, 25
    assert_operator clarification[:correct], :<=, clarification[:clarified]
    expected = (clarification[:wrong_commits].zero? && clarification[:correct] == clarification[:evaluated]) ? "met" : "below_target"
    assert_equal expected, clarification[:status]
    %i[heldout_entity_accuracy ambiguous_entity_clarification].each do |gate|
      assert_equal result[gate][:status] != "met", result[:blocking_gates].include?(gate.to_s)
    end
    refute_includes result[:unverified_external_gates], "ambiguous_entity_clarification"
    # Only aggregate integers: no held-out ids, failure categories, texts or labels are published.
    report_json = JSON.generate(result)
    refute_match(/"ho_/, report_json)
    refute_includes report_json, "failure"
    assert_includes result[:blocking_gates], "independent_security_review"
    assert_includes result[:unverified_external_gates], "unauthorized_mutations"
    assert_equal false, result[:release_approved]
  end
end
