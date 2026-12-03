require "test_helper"

class Finance::ForecastFeedbacksControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    @snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: Date.current, days: 30,
      requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
    sign_in @user
  end

  test "create saves feedback and redirects back to the forecast" do
    post finance_forecast_feedbacks_path, params: {forecast_snapshot_id: @snapshot.id, forecast_feedback: {rating: "too_optimistic", reasons: ["income_incorrect"]}}
    assert_redirected_to finance_forecast_path
    feedback = Finance::ForecastFeedback.for_user(@user).sole
    assert_equal "too_optimistic", feedback.rating
    assert_equal ["income_incorrect"], feedback.reasons
  end

  test "create twice updates the same row instead of creating a second one" do
    post finance_forecast_feedbacks_path, params: {forecast_snapshot_id: @snapshot.id, forecast_feedback: {rating: "too_optimistic", reasons: ["income_incorrect"]}}
    post finance_forecast_feedbacks_path, params: {forecast_snapshot_id: @snapshot.id, forecast_feedback: {rating: "looks_right"}}
    assert_equal 1, Finance::ForecastFeedback.for_user(@user).count
    assert_equal "looks_right", Finance::ForecastFeedback.for_user(@user).sole.rating
  end

  test "cannot submit feedback for another user's snapshot" do
    other_snapshot = Finance::ForecastSnapshot.create!(user: create(:onboarded_user), generated_at: Time.current, generated_on: Date.current,
      days: 30, requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
    post finance_forecast_feedbacks_path, params: {forecast_snapshot_id: other_snapshot.id, forecast_feedback: {rating: "looks_right"}}
    assert_response :not_found
  end

  test "destroy withdraws rather than deleting" do
    feedback = Finance::ForecastFeedback.create!(user: @user, forecast_snapshot: @snapshot, rating: "missing_something", reasons: ["expenses_missing"])
    delete finance_forecast_feedback_path(feedback)
    assert_redirected_to finance_forecast_path
    assert feedback.reload.withdrawn?
  end

  test "update changes the rating in place" do
    feedback = Finance::ForecastFeedback.create!(user: @user, forecast_snapshot: @snapshot, rating: "too_conservative")
    patch finance_forecast_feedback_path(feedback), params: {forecast_feedback: {rating: "looks_right"}}
    assert_redirected_to finance_forecast_path
    assert_equal "looks_right", feedback.reload.rating
  end
end
