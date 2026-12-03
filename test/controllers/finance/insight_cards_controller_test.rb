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

  # --- propose_action / confirm_action: the one real executable insight action (AI Insight 2.0 ----
  # Phase 2, Workstream 2). These go through the real BillieCommand::Gateway pipeline end to end — no
  # mocking the gateway — so a passing test here is evidence the validator, risk policy and
  # confirmation requirement actually ran, not just that the controller called the right method names.

  def make_txn(day)
    csv = StringIO.new("Date,Description,Amount\n2026-01-#{day.to_s.rjust(2, "0")},Zorblax Atelier,-#{day}.00\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    @user.finance_transactions.order(:id).last
  end

  # One already-reviewed transaction (teaches Billie the category) plus one still-uncategorized
  # transaction from the same merchant (the real target transaction.recategorize would change).
  def categorization_insight_and_target
    reviewed = make_txn(1)
    Finance::Ledger.new(@user).update(reviewed, {category: "Shopping"}, verify_category: true)
    target = make_txn(2)
    Finance::CategorizationInsights.sync!(@user)
    [Finance::Insight.find_by!(user: @user, category: "data_quality"), target]
  end

  test "an advisory-only insight (no steps) refuses propose_action instead of fabricating an action" do
    post finance_insight_card_propose_action_path(@insight, format: :json)
    assert_response :unprocessable_entity
    assert_equal "no_executable_action", response.parsed_body["error"]
    assert_equal "new", @insight.reload.action_state
  end

  test "propose_action runs the real Gateway, asks for confirmation, and changes nothing yet" do
    insight, target = categorization_insight_and_target
    assert_not_equal "Shopping", target.reload.category

    post finance_insight_card_propose_action_path(insight, format: :json)
    assert_response :success
    events = response.parsed_body["events"]
    confirmation = events.find { |e| e["event"] == "command.confirmation_required" }
    assert confirmation, "expected command.confirmation_required, got: #{events.map { |e| e["event"] }}"
    assert confirmation["execution_id"].present?
    assert confirmation.dig("payload", "token").present?
    assert_equal "action_initiated", insight.reload.action_state
    # Still nothing committed: a mutation never auto-executes, even from an AI-agent-shaped proposal.
    assert_not_equal "Shopping", target.reload.category
  end

  test "confirm_action executes the proposed step and records a truthful action_completed only on real success" do
    insight, target = categorization_insight_and_target
    post finance_insight_card_propose_action_path(insight, format: :json)
    confirmation = response.parsed_body["events"].find { |e| e["event"] == "command.confirmation_required" }

    post finance_insight_card_confirm_action_path(insight, format: :json),
      params: {execution_id: confirmation["execution_id"], token: confirmation.dig("payload", "token"), acknowledged: true}
    assert_response :success
    events = response.parsed_body["events"]
    assert events.any? { |e| e["event"] == "command.completed" }, "expected command.completed, got: #{events.map { |e| e["event"] }}"
    assert_equal "action_completed", insight.reload.action_state
    assert_equal "Shopping", target.reload.category
  end

  test "confirm_action with the wrong token is refused and never marks the action completed" do
    insight, target = categorization_insight_and_target
    post finance_insight_card_propose_action_path(insight, format: :json)
    confirmation = response.parsed_body["events"].find { |e| e["event"] == "command.confirmation_required" }

    post finance_insight_card_confirm_action_path(insight, format: :json),
      params: {execution_id: confirmation["execution_id"], token: "not-the-real-token", acknowledged: true}
    assert_not_equal "action_completed", insight.reload.action_state
    assert_not_equal "Shopping", target.reload.category
  end

  test "confirm_action refuses an execution_id that isn't this insight's own last propose" do
    insight, _target = categorization_insight_and_target
    post finance_insight_card_propose_action_path(insight, format: :json)
    confirmation = response.parsed_body["events"].find { |e| e["event"] == "command.confirmation_required" }

    post finance_insight_card_confirm_action_path(insight, format: :json),
      params: {execution_id: "not-the-real-execution-id", token: confirmation.dig("payload", "token"), acknowledged: true}
    assert_response :unprocessable_entity
    assert_equal "execution_mismatch", response.parsed_body["error"]
  end

  test "a genuine command failure (not a client claim) records a truthful action_failed, never action_completed" do
    insight, target = categorization_insight_and_target
    post finance_insight_card_propose_action_path(insight, format: :json)
    confirmation = response.parsed_body["events"].find { |e| e["event"] == "command.confirmation_required" }
    # The data changed after the preview was shown: by the time of confirmation, every matching
    # transaction is already "Shopping", so the command genuinely has no transaction left to recategorize.
    target.update_columns(category: "Shopping")

    post finance_insight_card_confirm_action_path(insight, format: :json),
      params: {execution_id: confirmation["execution_id"], token: confirmation.dig("payload", "token"), acknowledged: true}
    assert_response :success
    events = response.parsed_body["events"]
    assert events.any? { |e| e["event"] == "command.failed" }, "expected a genuine command.failed, got: #{events.map { |e| e["event"] }}"
    assert_equal "action_failed", insight.reload.action_state
    assert_not_equal "action_completed", insight.action_state
  end

  test "a stranger can never propose an action against someone else's insight" do
    insight, _target = categorization_insight_and_target
    stranger = create(:onboarded_user)
    sign_out @user
    sign_in stranger

    post finance_insight_card_propose_action_path(insight, format: :json)
    assert_response :not_found
  end

  test "a stranger can never confirm an action against someone else's insight" do
    insight, _target = categorization_insight_and_target
    stranger = create(:onboarded_user)
    sign_out @user
    sign_in stranger

    post finance_insight_card_confirm_action_path(insight, format: :json), params: {execution_id: "x", token: "y", acknowledged: true}
    assert_response :not_found
  end
end
