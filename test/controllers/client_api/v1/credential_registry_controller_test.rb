require "test_helper"
require_relative "../../../support/billie_method_stub"
require_relative "../../../support/managed_ai_helpers"

class ClientApi::V1::CredentialRegistryControllerTest < ActionController::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @routes = ActionDispatch::Routing::RouteSet.new
    @routes.draw do
      post "/registry" => "client_api/v1/credential_registry#save"
      get "/registry" => "client_api/v1/credential_registry#show"
      post "/registry/verify" => "client_api/v1/credential_registry#verify"
    end
    @developer = create(:onboarded_user)
    request.headers["Authorization"] = "Bearer #{ClientApi::SessionToken.issue(@developer).first}"
    request.env["HTTPS"] = "on"
  end

  test "credential endpoints are absent from public routes and deny ordinary accounts" do
    assert_raises(ActionController::RoutingError) do
      Rails.application.routes.recognize_path("/api/client/v1/credential_registry", method: :post)
    end
    with_managed_env("BILLIE_ADMIN_OWNER_IDS" => nil) do
      stub_method(Rails.env, :development?, true) do
        get :show
        assert_response :not_found
      end
    end
  end

  test "saving a key returns masked metadata and never dispatches a test" do
    secret = "synthetic-backend-password"
    settings = Rails.application.config.x
    previous = settings.baie_durable_encryption
    settings.baie_durable_encryption = true
    with_managed_env("BILLIE_ADMIN_OWNER_IDS" => @developer.finance_owner_uid, "BILLIE_DEV_AI_LIVE" => "0") do
      stub_method(Rails.env, :development?, true) do
        stub_method(Ai::Gateway, :complete, ->(**) { flunk "unexpected inference" }) do
          post :save, params: {provider: "gemini", secret: secret, monthly_requests: 1}, as: :json
          assert_response :success
          assert_equal true, response.parsed_body.fetch("records").sole.fetch("has_secret")
          refute_includes response.body, secret
          assert_equal "no-store", response.headers["Cache-Control"]
          post :verify, params: {tier: "S1", consent: false}, as: :json
          assert_response :unprocessable_entity
        end
      end
    end
  ensure
    settings.baie_durable_encryption = previous
  end
end
