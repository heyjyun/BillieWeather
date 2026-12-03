require "test_helper"

# Desktop/native mirror of Finance::InsightCardsControllerTest, same card shape, via bearer auth.
class ClientApiInsightCardsTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current, category: "savings", priority: "medium")
  end

  def auth
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
  end

  test "index returns the authenticated device's own cards" do
    headers = auth
    get "/api/client/v1/insights", headers: headers
    assert_response :success
    cards = response.parsed_body["cards"]
    assert_equal 1, cards.length
    assert_equal "savings", cards.first["category"]
  end

  test "rating round-trips through update and withdraw" do
    headers = auth
    put "/api/client/v1/insights/#{@insight.id}/rating", params: {rating: "helpful", note: "Thanks"}, headers: headers, as: :json
    assert_equal "helpful", response.parsed_body["feedback"]["rating"]
    delete "/api/client/v1/insights/#{@insight.id}/rating", headers: headers
    assert_nil response.parsed_body["feedback"]
  end

  test "an event with an unknown kind is rejected" do
    headers = auth
    post "/api/client/v1/insights/#{@insight.id}/events", params: {kind: "bogus"}, headers: headers, as: :json
    assert_response :unprocessable_entity
  end

  test "refuses client-claimed action/outcome states — those are server-only" do
    headers = auth
    %w[action_initiated action_completed action_failed outcome_observed outcome_verified].each do |kind|
      post "/api/client/v1/insights/#{@insight.id}/events", params: {kind: kind}, headers: headers, as: :json
      assert_response :unprocessable_entity, "expected #{kind} to be rejected from a client request"
    end
  end

  test "without a bearer token the request is rejected" do
    get "/api/client/v1/insights"
    assert_response :unauthorized
  end
end
