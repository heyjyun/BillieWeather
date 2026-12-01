require "test_helper"
require_relative "../../../support/billie_method_stub"
require_relative "../../../support/managed_ai_helpers"

class ClientApi::V1::LearningControllerTest < ActionController::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @routes = ActionDispatch::Routing::RouteSet.new
    @routes.draw do
      get "/learning" => "client_api/v1/learning#show"
      post "/learning/start" => "client_api/v1/learning#start"
      post "/learning/complete" => "client_api/v1/learning#complete"
    end
    @operator = create(:onboarded_user, :with_managed_ai_consent, otp_secret: User.generate_otp_secret, otp_required_for_login: true) # developers need two-factor
    request.env["HTTPS"] = "on"
  end

  test "public routes and unsigned or unprivileged users cannot reach the control center" do
    assert_raises(ActionController::RoutingError) { Rails.application.routes.recognize_path("/api/client/v1/learning", method: :get) }
    get :show
    assert_response :unauthorized
    request.headers["Authorization"] = "Bearer #{ClientApi::SessionToken.issue(@operator).first}"
    stub_method(Rails.env, :development?, true) do
      with_managed_env("BILLIE_ADMIN_OWNER_IDS" => nil) { get :show }
    end
    assert_response :not_found
  end

  test "operator submits a structured candidate snapshot scoped to the authenticated account" do
    other = create(:onboarded_user, :with_managed_ai_consent)
    Finance::LearningScope.for_user(other).record!("decision_feedback", quantity: 17)
    Finance::LearningScope.for_user(@operator).record!("s0_classified", quantity: 2)
    request.headers["Authorization"] = "Bearer #{ClientApi::SessionToken.issue(@operator).first}"
    stub_method(Rails.env, :development?, true) do
      with_managed_env("BILLIE_ADMIN_OWNER_IDS" => @operator.finance_owner_uid) do
        post :start, params: {scope: "tenant", user_id: other.id, request_id: SecureRandom.uuid}, as: :json
        assert_response :success
        claimed = response.parsed_body
        assert_equal({"s0_classified" => 2}, claimed.fetch("evidence"))
        run = claimed.fetch("request_run_id")
        post :complete, params: {scope: "tenant", run_id: run, proposal: {action: "validate_candidates", versions: [], extra: "invalid"}}, as: :json
        assert_response :unprocessable_entity
        post :complete, params: {scope: "tenant", run_id: run, proposal: {action: "validate_candidates", versions: []}}, as: :json
        assert_response :success
        assert_equal "succeeded", response.parsed_body.fetch("history").first.fetch("status")
        assert_nil Finance::LearningScope.for_user(other).last_successful_learning_at
      end
    end
  end
end
