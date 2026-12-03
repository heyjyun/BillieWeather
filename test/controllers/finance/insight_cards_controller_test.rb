require "test_helper"

class Finance::InsightCardsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    @insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {"summary" => "ok"},
      generated_at: Time.current, category: "cash_flow", priority: "high")
    sign_in @user
  end

  test "index returns the user's cards as JSON" do
    get finance_insight_cards_path(format: :json)
    assert_response :success
    cards = response.parsed_body["cards"]
    assert_equal 1, cards.length
    assert_equal @insight.id.to_s, cards.first["id"]
    assert_equal "cash_flow", cards.first["category"]
    assert_nil cards.first["confidence"]
  end

  test "index filters by category and priority" do
    other = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current, category: "budget", priority: "low")
    get finance_insight_cards_path(format: :json), params: {category: "budget"}
    ids = response.parsed_body["cards"].map { |c| c["id"] }
    assert_equal [other.id.to_s], ids
  end

  test "index excludes dismissed cards for the for_you view but keeps them in history" do
    @insight.update!(action_state: "dismissed")
    get finance_insight_cards_path(format: :json), params: {view: "for_you"}
    assert_empty response.parsed_body["cards"]
    get finance_insight_cards_path(format: :json), params: {view: "history"}
    assert_equal 1, response.parsed_body["cards"].length
  end

  test "another user's cards are never returned or reachable by id" do
    stranger = create(:onboarded_user)
    sign_out @user
    sign_in stranger
    get finance_insight_cards_path(format: :json)
    assert_empty response.parsed_body["cards"]
    get finance_insight_card_path(@insight, format: :json)
    assert_response :not_found
  end

  test "create_event rejects an unknown kind" do
    post finance_insight_card_events_path(@insight, format: :json), params: {kind: "nonsense"}
    assert_response :unprocessable_entity
  end

  test "create_event records the event and advances action_state, never outcome_state" do
    assert_difference("Finance::InsightEvent.count", 1) do
      post finance_insight_card_events_path(@insight, format: :json), params: {kind: "dismissed"}
    end
    assert_response :success
    @insight.reload
    assert_equal "dismissed", @insight.action_state
    assert_equal "pending", @insight.outcome_state
  end

  test "create_event refuses client-claimed action/outcome states — those are server-only" do
    %w[action_initiated action_completed action_failed outcome_observed outcome_verified].each do |kind|
      post finance_insight_card_events_path(@insight, format: :json), params: {kind: kind}
      assert_response :unprocessable_entity, "expected #{kind} to be rejected from a client request"
    end
    assert_equal "new", @insight.reload.action_state
    assert_equal "pending", @insight.outcome_state
  end

  test "create_event rejects oversized metadata instead of storing it" do
    post finance_insight_card_events_path(@insight, format: :json), params: {kind: "displayed", metadata: {note: "a" * 3000}}
    assert_response :unprocessable_entity
  end

  test "update_rating stores helpful feedback with an allowlisted reason" do
    put finance_insight_card_rating_path(@insight, format: :json), params: {rating: "helpful", reasons: ["clear_explanation"]}
    assert_response :success
    assert_equal "helpful", response.parsed_body["feedback"]["rating"]
  end

  test "update_rating rejects an unknown rating" do
    put finance_insight_card_rating_path(@insight, format: :json), params: {rating: "meh"}
    assert_response :unprocessable_entity
  end

  test "destroy_rating withdraws feedback" do
    put finance_insight_card_rating_path(@insight, format: :json), params: {rating: "helpful"}
    delete finance_insight_card_destroy_rating_path(@insight, format: :json)
    assert_response :success
    assert_nil response.parsed_body["feedback"]
  end

  test "index can filter by feedback rating" do
    other = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current)
    put finance_insight_card_rating_path(@insight, format: :json), params: {rating: "not_helpful"}
    get finance_insight_cards_path(format: :json), params: {feedback: "not_helpful"}
    ids = response.parsed_body["cards"].map { |c| c["id"] }
    assert_equal [@insight.id.to_s], ids
    assert_not_includes ids, other.id.to_s
  end
end
