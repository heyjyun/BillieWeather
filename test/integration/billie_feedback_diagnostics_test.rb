require "test_helper"

class BillieFeedbackDiagnosticsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  test "only the owner can preview safe request metadata, and no report is sent" do
    user = create(:onboarded_user)
    row = BillieCommand::CommandRequest.create!(user: user, request_id: SecureRandom.uuid, schema_version: "1.0", client: "web",
      input_digest: "a" * 64, status: "clarification", route: "system1_server", normalized_input: "synthetic private text",
      intent: "synthetic private label", validation_outcome: "clarification")
    url = finance_billie_command_feedback_preview_path(request_id: row.request_id)
    get url, as: :json
    assert_response :unauthorized
    sign_in create(:onboarded_user)
    get url, as: :json
    assert_response :not_found
    sign_out :user
    sign_in user
    get url, as: :json
    assert_response :success
    assert_equal({"request_id" => row.request_id, "route" => "system1_server", "status" => "clarification",
      "validation" => "clarification"}, response.parsed_body.fetch("diagnostics"))
    assert_equal "entity", response.parsed_body.dig("question", "reason")
    assert_equal false, response.parsed_body.fetch("reward_invitation")
    assert_includes response.headers["Cache-Control"], "no-store"
  end

  test "a forged membership or grant amount never authorizes a contribution quote" do
    user = create(:onboarded_user)
    row = BillieCommand::CommandRequest.create!(user: user, request_id: SecureRandom.uuid, schema_version: "1.0",
      client: "web", input_digest: "b" * 64, status: "completed")
    url = finance_billie_command_contribution_quote_path(request_id: row.request_id)
    params = {activities: ["basic_feedback"], founding_member: true, credits: 99999}
    sign_in user
    post url, params: params, as: :json
    assert_response :forbidden
    grant = Community::Honor.grant!(user: user, kind: "founding_member", by: nil)
    post url, params: params, as: :json
    assert_response :success
    assert_equal 10, response.parsed_body.fetch("potential")
    post finance_billie_command_contribution_quote_path(request_id: SecureRandom.uuid), params: params, as: :json
    assert_response :not_found
    row.update!(status: "clarification")
    post url, params: params, as: :json
    assert_response :conflict
    row.update!(status: "completed")
    grant.revoke!(by: nil)
    post url, params: params, as: :json
    assert_response :forbidden
  end
end
