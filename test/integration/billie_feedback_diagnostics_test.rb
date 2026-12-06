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

  test "the same request identifier in two books selects each owner's diagnostics and reward entitlement" do
    member, ordinary = create_list(:onboarded_user, 2)
    Community::Honor.grant!(user: member, kind: "founding_member", by: nil)
    id = SecureRandom.uuid
    shared = {schema_version: "1.0", client: "web", request_id: id, input_digest: "b" * 64, route: "system1_server"}
    BillieCommand::CommandRequest.create!(**shared, user: member, status: "completed", intent: "forecast.run")
    BillieCommand::CommandRequest.create!(**shared, user: ordinary, status: "clarification", validation_outcome: "clarification")
    preview = finance_billie_command_feedback_preview_path(request_id: id)
    quote = finance_billie_command_contribution_quote_path(request_id: id)
    [[ordinary, "entity", {"status" => "clarification", "validation" => "clarification"}, :forbidden],
      [member, "financial_reasoning", {"status" => "completed", "intent" => "forecast.run"}, :success]].each do |user, reason, expected, quote_status|
      sign_in user
      get preview, as: :json
      assert_response :success
      assert_equal expected.merge("request_id" => id, "route" => "system1_server"), response.parsed_body.fetch("diagnostics")
      assert_equal reason, response.parsed_body.dig("question", "reason")
      assert_includes response.headers["Cache-Control"], "no-store"
      post quote, params: {activities: ["basic_feedback"]}, as: :json
      assert_response quote_status
      sign_out :user
    end
  end

  test "an ordinary contributor can preview redacted metadata until its own retention deadline" do
    owner = create(:onboarded_user)
    sign_in owner
    now = Time.current
    attrs = {user: owner, schema_version: "1.0", client: "web", input_digest: "a" * 64,
             status: "failed", route: "system1_server", intent: "forecast.run"}
    old = BillieCommand::CommandRequest.create!(**attrs, request_id: SecureRandom.uuid, created_at: now - 31.days,
      normalized_input: "Synthetic private amount", raw_expires_at: now - 1.day)
    current = BillieCommand::CommandRequest.create!(**attrs, request_id: SecureRandom.uuid)
    url = finance_billie_command_feedback_preview_path(request_id: old.request_id)
    get url, as: :json
    assert_response :success
    initial = response.parsed_body
    assert_equal false, initial.fetch("reward_invitation")
    assert_equal "financial_reasoning", initial.dig("question", "reason")
    refute_includes response.body, "Synthetic private amount"
    retention = BillieCommand::Observability::Retention
    assert_equal 1, retention.for_user(owner.id, now)[:raw_inputs_erased]
    assert_nil old.reload.normalized_input
    get url, as: :json
    assert_response :success
    assert_equal initial, response.parsed_body
    assert_equal 1, retention.for_user(owner.id, old.created_at + retention::METADATA_DAYS.days + 1.second)[:requests_deleted]
    get url, as: :json
    assert_response :not_found
    get finance_billie_command_feedback_preview_path(request_id: current.request_id), as: :json
    assert_response :success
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
