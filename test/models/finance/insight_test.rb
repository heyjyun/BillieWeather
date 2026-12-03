require "test_helper"

class Finance::InsightTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
  end

  def build_insight(**attrs)
    Finance::Insight.new({user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current}.merge(attrs))
  end

  test "defaults to a medium-priority, new, pending-outcome card" do
    insight = build_insight
    assert insight.valid?
    assert_equal "medium", insight.priority
    assert_equal "new", insight.action_state
    assert_equal "pending", insight.outcome_state
    assert_nil insight.confidence
    refute insight.confidence_meaningful?
  end

  test "rejects a priority outside the allowed set" do
    insight = build_insight(priority: "urgent")
    refute insight.valid?
    assert_includes insight.errors[:priority], "is not included in the list"
  end

  test "rejects an action_state outside the allowed set" do
    insight = build_insight(action_state: "snoozed")
    refute insight.valid?
    assert_includes insight.errors[:action_state], "is not included in the list"
  end

  test "rejects a category outside the allowed set but allows a blank category" do
    refute build_insight(category: "astrology").valid?
    assert build_insight(category: nil).valid?
    assert build_insight(category: "cash_flow").valid?
  end

  test "rejects a confidence outside 0..1" do
    refute build_insight(confidence: 1.5).valid?
    refute build_insight(confidence: -0.1).valid?
    assert build_insight(confidence: 0.92).valid?
  end

  test "confidence_meaningful? is only true once a confidence value is actually set" do
    assert build_insight(confidence: 0.5).confidence_meaningful?
    refute build_insight(confidence: nil).confidence_meaningful?
  end

  test "cards scope excludes the internal loan_servicing document store" do
    card = build_insight.tap(&:save!)
    doc = build_insight(kind: "loan_servicing").tap(&:save!)
    assert_includes Finance::Insight.cards, card
    refute_includes Finance::Insight.cards, doc
  end

  test "active scope excludes dismissed cards but keeps deferred ones" do
    dismissed = build_insight(action_state: "dismissed").tap(&:save!)
    deferred = build_insight(action_state: "deferred").tap(&:save!)
    refute_includes Finance::Insight.active, dismissed
    assert_includes Finance::Insight.active, deferred
  end

  test "by_priority orders high before medium before low" do
    low = build_insight(priority: "low").tap(&:save!)
    high = build_insight(priority: "high").tap(&:save!)
    medium = build_insight(priority: "medium").tap(&:save!)
    ordered = Finance::Insight.where(id: [low.id, high.id, medium.id]).by_priority.to_a
    assert_equal [high, medium, low], ordered
  end
end
