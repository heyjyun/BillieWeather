require "test_helper"
require "support/managed_ai_helpers"

# PWA-157 (ready patch, not applied): rejected Ask Billie questions and invalid insight events answer with a
# stable error code instead of an exception sentence. Copy to test/controllers/client_api/ after applying
# pwa-157-client-api-error-codes.patch. No provider is called.
class ClientApiErrorEnvelopeTest < ActionDispatch::IntegrationTest
  include ManagedAiHelpers

  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    Finance::AskBilliePermission.update!(@user, "denied")
  end

  def auth
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
  end

  test "an invalid Ask Billie question returns a code and a separate message" do
    headers = auth
    with_managed do
      get "/api/client/v1/ai", headers: headers
      route_key = response.parsed_body.dig("conversation", "route_key")
      post "/api/client/v1/ai/ask", params: {consent: true, route_key: route_key, messages: [{role: "assistant", content: "hi"}]},
        headers: headers, as: :json
    end
    assert_response :unprocessable_entity
    assert_equal "invalid_question", response.parsed_body["error"]
    assert response.parsed_body["message"].present?
  end
end
