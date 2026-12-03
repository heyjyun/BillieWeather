require "test_helper"

class Finance::InsightOutcomesTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    Finance::InsightOutcomes.verifiers.clear
  end

  def completed_insight(**attrs)
    Finance::Insight.create!({user: @user, source: "rules", kind: "general", content: {}, action_state: "action_completed"}.merge(generated_at: 20.days.ago).merge(attrs))
  end

  teardown { Finance::InsightOutcomes.verifiers.clear }

  test "a completed insight younger than the observation window is left pending" do
    insight = completed_insight(generated_at: 2.days.ago)
    Finance::InsightOutcomes.sweep!(@user)
    assert_equal "pending", insight.reload.outcome_state
    assert_empty Finance::InsightEvent.where(insight: insight)
  end

  test "an old completed insight with no registered verifier for its category advances to observed, never verified" do
    insight = completed_insight(category: "budget")
    Finance::InsightOutcomes.sweep!(@user)
    assert_equal "observed", insight.reload.outcome_state
    assert_equal ["outcome_observed"], Finance::InsightEvent.where(insight: insight).pluck(:kind)
  end

  test "dismissal or inactivity never advances the outcome on their own: only action_completed insights are swept" do
    dismissed = completed_insight(action_state: "dismissed")
    Finance::InsightOutcomes.sweep!(@user)
    assert_equal "pending", dismissed.reload.outcome_state
  end

  test "a verifier confirming an effect marks the insight verified with an event" do
    Finance::InsightOutcomes.register("budget") { |_insight| true }
    insight = completed_insight(category: "budget")
    Finance::InsightOutcomes.sweep!(@user)
    assert_equal "verified", insight.reload.outcome_state
    assert_equal ["outcome_verified"], Finance::InsightEvent.where(insight: insight).pluck(:kind)
  end

  test "a verifier returning false or nil stays at observed, not verified" do
    Finance::InsightOutcomes.register("budget") { |_insight| false }
    insight = completed_insight(category: "budget")
    Finance::InsightOutcomes.sweep!(@user)
    assert_equal "observed", insight.reload.outcome_state
  end

  test "advance! is idempotent: re-running does not duplicate events once already observed or verified" do
    insight = completed_insight(category: "budget")
    Finance::InsightOutcomes.advance!(insight)
    Finance::InsightOutcomes.advance!(insight.reload)
    assert_equal ["outcome_observed"], Finance::InsightEvent.where(insight: insight).pluck(:kind)
  end

  test "register rejects an unknown category" do
    assert_raises(ArgumentError) { Finance::InsightOutcomes.register("not_a_real_category") { true } }
  end
end
