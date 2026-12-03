require "test_helper"

class BillieContributionInvitationGuardsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, email: "feedback-#{SecureRandom.uuid}@example.com")
    sign_in @user
  end

  test "correct local guard refusals do not invite a founder to earn but ordinary unsupported requests still can" do
    founder!
    %w[guard:negated guard:hypothetical].each do |rule|
      row = record("unsupported", route: "system1_server", rule_id: rule, error_code: "unsupported", execution_outcome: "not_committed")
      assert_equal false, preview(row).fetch("reward_invitation"), rule
    end
    genuine = record("unsupported", route: "system2", error_code: "unsupported", execution_outcome: "not_committed")
    assert_equal true, preview(genuine).fetch("reward_invitation")
  end

  test "operational refusals and invalid mandatory answers do not generate rewarded invitations" do
    founder!
    %w[ai_not_allowed ai_unavailable sensitive_content execution_error synthetic_private_code].each do |code|
      result = preview(record("failed", route: "system2", error_code: code))
      assert_equal false, result.fetch("reward_invitation")
      refute_includes result.fetch("diagnostics").values, code
    end
    invalid = record("failed", route: "system1_server", validation_outcome: "clarification", error_code: "clarification_invalid")
    assert_equal false, preview(invalid).fetch("reward_invitation")
    post finance_billie_command_contribution_quote_path(request_id: invalid.request_id),
      params: {activities: ["basic_feedback"]}, as: :json
    assert_response :conflict
    assert_equal true, preview(record("failed", route: "system2", error_code: "ai_invalid_result")).fetch("reward_invitation")
  end

  test "cancelling a required clarification cannot turn that activity into a quoted reward" do
    founder!
    cancelled = record("cancelled", route: "system1_server", intent: "transaction.create",
      validation_outcome: "clarification", confirmation_outcome: "cancelled")
    feedback = preview(cancelled)
    assert_equal false, feedback.fetch("reward_invitation")
    assert_equal true, feedback.fetch("question").fetch("optional")
    post finance_billie_command_contribution_quote_path(request_id: cancelled.request_id),
      params: {activities: ["basic_feedback"]}, as: :json
    assert_response :conflict
  end

  test "ordinary users can voluntarily give feedback on a genuine failure without a reward invitation" do
    failed = record("failed", route: "system2", error_code: "ai_invalid_result", execution_outcome: "not_committed")
    feedback = preview(failed)
    assert_equal false, feedback.fetch("reward_invitation")
    assert_equal true, feedback.fetch("question").fetch("optional")

    answer = @user.finance_assistant_messages.create!(role: "assistant", content: "Synthetic answer", page: "dashboard")
    put finance_assistant_message_rating_path(id: answer.id), params: {rating: "not_helpful"}, as: :json
    assert_response :success
    assert_equal "not_helpful", Finance::MessageRating.history(@user).fetch(answer.id.to_s)
  end

  private

  def founder!
    Community::Honor.grant!(user: @user, kind: "founding_member", by: nil)
  end

  def record(status, **attributes)
    BillieCommand::CommandRequest.create!(user: @user, request_id: SecureRandom.uuid, schema_version: "1.0", client: "web",
      input_digest: "b" * 64, status: status, **attributes)
  end

  def preview(row)
    get finance_billie_command_feedback_preview_path(request_id: row.request_id), as: :json
    assert_response :success
    response.parsed_body
  end
end
