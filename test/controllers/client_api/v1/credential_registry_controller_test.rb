require "test_helper"
require_relative "../../../support/billie_method_stub"
require_relative "../../../support/managed_ai_helpers"

class ClientApi::V1::CredentialRegistryControllerTest < ActionController::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @routes = ActionDispatch::Routing::RouteSet.new
    @routes.draw do
      put "/registry/:tier" => "client_api/v1/credential_registry#assign"
      get "/registry" => "client_api/v1/credential_registry#show"
    end
    @developer = create(:onboarded_user, :with_managed_ai_consent, otp_secret: User.generate_otp_secret, otp_required_for_login: true) # developers need two-factor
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
    Dir.mktmpdir do |dir|
      vault = Ai::LayerVault.new(root: File.join(dir, "data"), key_path: File.join(dir, "keys/master"))
      with_managed_env("BILLIE_ADMIN_OWNER_IDS" => @developer.finance_owner_uid, "BILLIE_DEV_AI_LIVE" => "0") do
        stub_method(Rails.env, :development?, true) do
          stub_method(Ai::LayerVault, :new, vault) do
            stub_method(Ai::Gateway, :complete, ->(**) { flunk "saving a key attempted inference" }) do
              put :assign, params: {tier: "S2", secret: secret, model: "gemini-fixture-flash-lite", enabled: false}, as: :json
              assert_response :success
              systems = response.parsed_body.fetch("systems")
              assert_equal ["S2"], systems.select { |row| row["configured"] }.pluck("tier")
              refute_includes response.body, secret
              assert_equal "no-store", response.headers["Cache-Control"]
            end
          end
        end
      end
    end
  end
end
