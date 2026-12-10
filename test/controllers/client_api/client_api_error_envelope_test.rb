require "test_helper"
require "support/managed_ai_helpers"

# Rejected questions expose a stable code and a separate display message. Managed inference is mocked.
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

  test "an invalid insight event identifies the affected fields" do
    insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {},
      generated_at: Time.current, category: "savings", priority: "medium")
    event = Finance::InsightEvent.new
    event.errors.add(:occurred_at, :blank)
    headers = auth
    Finance::InsightEvent.stub(:record!, ->(*) { raise ActiveRecord::RecordInvalid.new(event) }) do
      post "/api/client/v1/insights/#{insight.id}/events", params: {kind: "displayed"}, headers: headers, as: :json
    end
    assert_response :unprocessable_entity
    assert_equal({"error" => "invalid", "fields" => ["occurred_at"]}, response.parsed_body)
  end
end
