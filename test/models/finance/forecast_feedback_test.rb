require "test_helper"

class FinanceForecastFeedbackTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: Date.current,
      days: 30, requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
  end

  def build_feedback(**overrides)
    Finance::ForecastFeedback.new({user: @user, forecast_snapshot: @snapshot, rating: "too_optimistic", reasons: ["income_incorrect"]}.merge(overrides))
  end

  test "a valid feedback can be created" do
    assert build_feedback.save
  end

  test "reasons are rejected when the rating is looks_right" do
    refute build_feedback(rating: "looks_right", reasons: ["income_incorrect"]).valid?
    assert build_feedback(rating: "looks_right", reasons: []).valid?
  end

  test "unknown reasons or ratings are rejected" do
    refute build_feedback(reasons: ["not_a_real_reason"]).valid?
    refute build_feedback(rating: "somewhat_right").valid?
  end

  test "cannot reference another owner's snapshot" do
    other = create(:user)
    refute build_feedback(user: other).valid?
  end

  test "mutable: a person can change their mind in place rather than creating a new row" do
    feedback = build_feedback
    feedback.save!
    feedback.update!(rating: "looks_right", reasons: [])
    assert_equal 1, Finance::ForecastFeedback.for_user(@user).count
    assert_equal "looks_right", feedback.reload.rating
  end

  test "withdraw! marks withdrawn_at without deleting the row" do
    feedback = build_feedback
    feedback.save!
    feedback.withdraw!
    assert feedback.withdrawn?
    refute_includes Finance::ForecastFeedback.active.for_user(@user), feedback
    assert_includes Finance::ForecastFeedback.for_user(@user), feedback
  end

  test "one feedback row per person per snapshot" do
    build_feedback.save!
    assert_raises(ActiveRecord::RecordNotUnique) { build_feedback.save!(validate: false) }
  end
end
