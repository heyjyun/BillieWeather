require "test_helper"

class ClientApiAssistantPreferencesTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current)
  end

  def auth
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
  end

  test "an insight's dismissed status round-trips through the device-sync endpoint" do
    headers = auth
    put "/api/client/v1/assistant_preferences", params: {key: "insight:#{@insight.id}", value: {status: "dismissed"}, expected: nil}, headers: headers, as: :json
    assert_response :success
    assert_equal "dismissed", response.parsed_body.dig("insight:#{@insight.id}", "status")

    get "/api/client/v1/assistant_preferences", headers: headers
    assert_equal "dismissed", response.parsed_body.dig("insight:#{@insight.id}", "status")
  end

  test "a rating round-trips through the device-sync endpoint and can be withdrawn" do
    headers = auth
    put "/api/client/v1/assistant_preferences", params: {key: "insight_rating:#{@insight.id}", value: {rating: "helpful", reasons: ["clear_explanation"]}, expected: nil}, headers: headers, as: :json
    assert_response :success
    assert_equal "helpful", response.parsed_body.dig("insight_rating:#{@insight.id}", "rating")

    put "/api/client/v1/assistant_preferences", params: {key: "insight_rating:#{@insight.id}", value: nil, expected: {rating: "helpful", reasons: ["clear_explanation"], note: ""}}, headers: headers, as: :json
    assert_response :success
    refute response.parsed_body.key?("insight_rating:#{@insight.id}")
  end

  test "a per-device local identifier never crosses this endpoint" do
    headers = auth
    put "/api/client/v1/assistant_preferences", params: {key: "categories_review:99", value: {status: "dismissed"}, expected: nil}, headers: headers, as: :json
    assert_response :unprocessable_entity
  end

  test "a stale expected value is rejected without applying the write" do
    headers = auth
    put "/api/client/v1/assistant_preferences", params: {key: "insight_rating:#{@insight.id}", value: {rating: "helpful"}, expected: nil}, headers: headers, as: :json
    put "/api/client/v1/assistant_preferences", params: {key: "insight_rating:#{@insight.id}", value: {rating: "not_helpful"}, expected: {rating: "wrong_prior_value"}}, headers: headers, as: :json
    assert_response :success
    # expected mismatch means the write is silently a no-op returning current state, not an error.
    assert_equal "helpful", response.parsed_body.dig("insight_rating:#{@insight.id}", "rating")
  end
end
