require "test_helper"

class Finance::ForecastPerformanceControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    sign_in @user
  end

  test "shows an honest empty state with no verified outcomes" do
    get finance_forecast_performance_path
    assert_response :success
    assert_select "#forecast-performance-empty"
    assert_select "#forecast-performance-horizons", count: 0
  end

  test "shows real metrics computed from a verified outcome" do
    snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: Date.current - 40, days: 30,
      requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
    Finance::ForecastOutcome.create!(user: @user, forecast_snapshot: snapshot, state: "verified", evaluated_at: Time.current,
      horizon_days: 30, currency: "USD", predicted_ending_balance: "1150", actual_ending_balance: "1200", balance_error: "50",
      predicted_inflows: "600", actual_inflows: "650", predicted_outflows: "450", actual_outflows: "450", error_causes: ["unexpected_income"])

    get finance_forecast_performance_path
    assert_response :success
    assert_select "#forecast-performance-horizon-30"
    assert_select "#forecast-performance-error-attribution", text: /Unexpected income/
  end

  test "another user's outcomes never appear" do
    stranger = create(:onboarded_user)
    snapshot = Finance::ForecastSnapshot.create!(user: stranger, generated_at: Time.current, generated_on: Date.current - 40, days: 30,
      requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
    Finance::ForecastOutcome.create!(user: stranger, forecast_snapshot: snapshot, state: "verified", evaluated_at: Time.current,
      horizon_days: 30, currency: "USD", error_causes: [])

    get finance_forecast_performance_path
    assert_select "#forecast-performance-empty"
  end
end
