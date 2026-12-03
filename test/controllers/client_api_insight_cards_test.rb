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

  # --- propose_action / confirm_action: mirrors Finance::InsightCardsControllerTest exactly, over the --
  # bearer-token transport instead of the website session.

  def make_txn(day)
    csv = StringIO.new("Date,Description,Amount\n2026-01-#{day.to_s.rjust(2, "0")},Zorblax Atelier,-#{day}.00\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    @user.finance_transactions.order(:id).last
  end

  def categorization_insight_and_target
    reviewed = make_txn(1)
    Finance::Ledger.new(@user).update(reviewed, {category: "Shopping"}, verify_category: true)
    target = make_txn(2)
    Finance::CategorizationInsights.sync!(@user)
    [Finance::Insight.find_by!(user: @user, category: "data_quality"), target]
  end

  test "an advisory-only insight (no steps) refuses propose_action instead of fabricating an action" do
    headers = auth
    post "/api/client/v1/insights/#{@insight.id}/propose_action", headers: headers, as: :json
    assert_response :unprocessable_entity
    assert_equal "no_executable_action", response.parsed_body["error"]
  end

  test "propose_action then confirm_action runs the real Gateway end to end and executes only after confirmation" do
    headers = auth
    insight, target = categorization_insight_and_target
    assert_not_equal "Shopping", target.reload.category

    post "/api/client/v1/insights/#{insight.id}/propose_action", headers: headers, as: :json
    assert_response :success
    confirmation = response.parsed_body["events"].find { |e| e["event"] == "command.confirmation_required" }
    assert confirmation, "expected command.confirmation_required"
    assert_equal "action_initiated", insight.reload.action_state
    assert_not_equal "Shopping", target.reload.category

    post "/api/client/v1/insights/#{insight.id}/confirm_action",
      params: {execution_id: confirmation["execution_id"], token: confirmation.dig("payload", "token"), acknowledged: true}, headers: headers, as: :json
    assert_response :success
    events = response.parsed_body["events"]
    assert events.any? { |e| e["event"] == "command.completed" }, "expected command.completed, got: #{events.map { |e| e["event"] }}"
    assert_equal "action_completed", insight.reload.action_state
    assert_equal "Shopping", target.reload.category
  end

  test "confirm_action with the wrong token never marks the action completed" do
    headers = auth
    insight, target = categorization_insight_and_target
    post "/api/client/v1/insights/#{insight.id}/propose_action", headers: headers, as: :json
    confirmation = response.parsed_body["events"].find { |e| e["event"] == "command.confirmation_required" }

    post "/api/client/v1/insights/#{insight.id}/confirm_action",
      params: {execution_id: confirmation["execution_id"], token: "not-the-real-token", acknowledged: true}, headers: headers, as: :json
    assert_not_equal "action_completed", insight.reload.action_state
    assert_not_equal "Shopping", target.reload.category
  end

  test "a genuine command failure records a truthful action_failed over the bearer-token transport too" do
    headers = auth
    insight, target = categorization_insight_and_target
    post "/api/client/v1/insights/#{insight.id}/propose_action", headers: headers, as: :json
    confirmation = response.parsed_body["events"].find { |e| e["event"] == "command.confirmation_required" }
    target.update_columns(category: "Shopping")

    post "/api/client/v1/insights/#{insight.id}/confirm_action",
      params: {execution_id: confirmation["execution_id"], token: confirmation.dig("payload", "token"), acknowledged: true}, headers: headers, as: :json
    assert_response :success
    events = response.parsed_body["events"]
    assert events.any? { |e| e["event"] == "command.failed" }, "expected a genuine command.failed, got: #{events.map { |e| e["event"] }}"
    assert_equal "action_failed", insight.reload.action_state
  end

  test "propose_action and confirm_action are refused without a bearer token" do
    post "/api/client/v1/insights/#{@insight.id}/propose_action"
    assert_response :unauthorized
    post "/api/client/v1/insights/#{@insight.id}/confirm_action", params: {execution_id: "x", token: "y", acknowledged: true}
    assert_response :unauthorized
  end
end
