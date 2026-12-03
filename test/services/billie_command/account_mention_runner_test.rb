require "test_helper"

class BillieCommandAccountMentionRunnerTest < ActiveSupport::TestCase
  test "first-turn interpretation and record selection use their own candidate denominator" do
    report = BillieCommand::Evals::AccountMentionRunner.run
    assert_equal "first_turn_account", report[:stage]
    assert_equal "candidate", report[:split]
    assert_equal 8, report[:cases]
    assert_equal 4, report[:explicit_resolution_cases]
    assert_equal 2, report[:expected_clarification_cases]
    assert_equal 0, report[:foreign_references]
    assert_empty report[:failures]
  end
end
