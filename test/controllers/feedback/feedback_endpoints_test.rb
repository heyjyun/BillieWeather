require "test_helper"
require_relative "../../services/feedback/feedback_test_support"
require_relative "../../support/community_support_helpers"

# Endpoints are drawn by config/initializers/feedback.rb (routes_reloader.paths << config/routes/feedback.rb);
# these tests exercise that registration. Synthetic data only; no network, no provider calls.
class Feedback::EndpointsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include FeedbackTestSupport
  include CommunitySupportHelpers

  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @other = create(:onboarded_user, usage_region: "US")
    @message = answer_for(@user)
    @theirs = answer_for(@other, question: "Their question", answer: "Their answer")
  end

  def submit_params(message = @message, **extra)
    {surface: "ask_billie", subject_id: message.id.to_s, kind: "issue", failure_type: "unhelpful", expected_behavior: "Be specific."}.merge(extra)
  end

  test "web: signed-out is refused and the owner can submit, list, withdraw and delete" do
    get "/app/feedback/reports"
    refute_equal 200, response.status

    sign_in @user
    post "/app/feedback/reports", params: submit_params, as: :json
    assert_response :created
    id = response.parsed_body.dig("report", "id")
    assert_equal "submitted", response.parsed_body.dig("report", "status")
    assert_includes response.headers["Cache-Control"], "no-store"

    get "/app/feedback/reports"
    assert_equal [id], response.parsed_body["reports"].map { |r| r["id"] }

    post "/app/feedback/reports/#{id}/withdraw"
    assert_response :success
    assert_equal "withdrawn", response.parsed_body.dig("report", "status")

    delete "/app/feedback/reports/#{id}"
    assert_response :success
    assert_nil Feedback::Report.find_by(id: id)
    assert Feedback::Tombstone.exists?(report_id: id)
  end

  test "users only reach their own reports and responses" do
    mine = Feedback::Submission.new(@user, submit_params.stringify_keys).call.first
    sign_in @other
    post "/app/feedback/reports/#{mine.id}/withdraw"
    assert_response :not_found
    delete "/app/feedback/reports/#{mine.id}"
    assert_response :not_found
    assert Feedback::Report.exists?(mine.id)
    get "/app/feedback/reports"
    assert_empty response.parsed_body["reports"]
    post "/app/feedback/reports", params: submit_params(@message), as: :json
    assert_response :not_found
    get "/app/feedback/preview", params: {surface: "ask_billie", subject_id: @message.id}
    assert_response :not_found
  end

  test "client-supplied owner, status and reward fields are ignored" do
    sign_in @user
    post "/app/feedback/reports", params: submit_params(user_id: @other.id, status: "validated", reward_status: "issued", severity: "high"), as: :json
    assert_response :created
    report = Feedback::Report.find(response.parsed_body.dig("report", "id"))
    assert_equal @user.id, report.user_id
    assert_not_equal "validated", report.status
    assert_equal "none", report.reward_status
  end

  test "invalid input is a 422 and the kill switch answers 404" do
    sign_in @user
    post "/app/feedback/reports", params: submit_params(kind: "bogus"), as: :json
    assert_response :unprocessable_entity
    with_env("BILLIE_FEATURE_FEEDBACK" => "0") do
      get "/app/feedback/reports"
      assert_response :not_found
    end
  end

  test "app: bearer token reaches the same contract" do
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    headers = {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
    get "/api/client/v1/feedback/reports", headers: headers
    assert_response :success
    post "/api/client/v1/feedback/reports", params: submit_params, headers: headers, as: :json
    assert_response :created
    get "/api/client/v1/feedback/reports"
    refute_equal 200, response.status
  end

  test "triage is administrators only" do
    report = Feedback::Submission.new(@user, submit_params.stringify_keys).call.first
    sign_in @user
    get "/supportadmin/feedback"
    assert_response :not_found
    post "/supportadmin/feedback/#{report.id}/reject"
    assert_response :not_found
    assert_not_equal "rejected", report.reload.status

    with_env("BILLIE_ADMIN_OWNER_IDS" => @other.finance_owner_uid) do
      sign_in @other
      get "/supportadmin/feedback"
      assert_response :success
      post "/supportadmin/feedback/#{report.id}/reject", params: {reason: "not_reproducible"}
      assert_response :see_other
      assert_equal "rejected", report.reload.status
    end
  end
end
