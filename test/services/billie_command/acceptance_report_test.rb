require "test_helper"

class BillieCommand::AcceptanceReportTest < ActiveSupport::TestCase
  test "acceptance uses integer counts at the threshold and requires an observed denominator" do
    report = BillieCommand::Evals::AcceptanceReport
    assert_equal "below_target", report.accuracy(97_999, 100_000, 98)[:status]
    assert_equal "met", report.accuracy(98, 100, 98)[:status]
    assert_equal "unmeasured", report.accuracy(0, 0, 99)[:status]
  end

  test "sealed command results and candidate inventory are published as aggregates only" do
    result = BillieCommand::Evals::AcceptanceReport.run
    assert_equal %i[blocking_gates candidate_entity_inventory command_cases corpus false_mutation_plans first_pass foreign_account_references heldout_entity_accuracy intent release_approved report_version split subject unverified_external_gates], result.keys.sort
    assert_equal "heldout", result[:split]
    assert_operator result.dig(:intent, :evaluated), :>=, result.dig(:first_pass, :evaluated)
    assert_operator result.dig(:first_pass, :evaluated), :>, 0
    assert_operator result.dig(:candidate_entity_inventory, :distinct_cases), :>, 0
    assert_equal "unmeasured", result.dig(:heldout_entity_accuracy, :status)
    assert_includes result[:blocking_gates], "heldout_entity_accuracy"
    assert_includes result[:blocking_gates], "independent_security_review"
    assert_includes result[:unverified_external_gates], "unauthorized_mutations"
    assert_equal false, result[:release_approved]
  end
end
