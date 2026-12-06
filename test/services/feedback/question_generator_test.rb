require "test_helper"
require_relative "feedback_test_support"

class Feedback::QuestionGeneratorTest < ActiveSupport::TestCase
  include FeedbackTestSupport

  setup do
    @user = create(:onboarded_user)
    @message = answer_for(@user, question: "Move my coffee to dining", answer: "Done.")
    @subject = Feedback::Subject.resolve(@user, surface: "ask_billie", ref: @message.id.to_s)
  end

  test "every failure type gets its own deterministic questions derived from the request and response" do
    expected = {"intent" => %w[intended_intent description], "entity" => %w[intended_entity expected_behavior],
                "classification" => %w[correct_category description], "context" => %w[description expected_behavior],
                "financial_reasoning" => %w[reasoning_part expected_behavior], "extraction" => %w[extraction_field expected_behavior],
                "suggested_action" => %w[action_issue expected_behavior], "unhelpful" => %w[expected_behavior description]}
    assert_equal Feedback::Report::FAILURE_TYPES.sort, expected.keys.sort
    expected.each do |type, ids|
      first = Feedback::QuestionGenerator.for(@user, @subject, failure_type: type)
      assert_equal type, first[:failure_type]
      assert_equal ids, first[:questions].map { |q| q[:id] }, type
      assert first[:questions].all? { |q| q[:optional] && q[:prompt].present? }, type
      assert_equal "Move my coffee to dining", first[:context][:request]
      assert_equal "Done.", first[:context][:response]
      assert_equal first, Feedback::QuestionGenerator.for(@user, @subject, failure_type: type), "deterministic: #{type}"
    end
  end

  test "choice options come only from the owner's own book" do
    mine = Finance::Category.create!(user: @user, name: "Synthetic Dining")
    other = create(:onboarded_user)
    Finance::Category.create!(user: other, name: "Someone Else Category")
    options = Feedback::QuestionGenerator.for(@user, @subject, failure_type: "classification")[:questions].first[:options]
    assert_includes options, {value: "category:#{mine.id}", label: "Synthetic Dining"}
    refute options.any? { |option| option[:label] == "Someone Else Category" }
    assert_equal "other", options.last[:value]
  end

  test "an unknown failure type falls back to the suspected failure and a command plan shapes the action question" do
    assert_equal "unhelpful", Feedback::QuestionGenerator.for(@user, @subject, failure_type: "drop table")[:failure_type]
    request = BillieCommand::CommandRequest.create!(user: @user, request_id: SecureRandom.uuid, schema_version: "1.0", client: "web",
      input_digest: "c" * 64, status: "completed", route: "system2", intent: "forecast.run", execution_outcome: "committed")
    subject = Feedback::Subject.resolve(@user, surface: "command", ref: request.request_id)
    generated = Feedback::QuestionGenerator.for(@user, subject)
    assert_equal "financial_reasoning", generated[:failure_type]
    assert_equal "financial_reasoning", subject.suspected_failure
  end
end
