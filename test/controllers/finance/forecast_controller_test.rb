require "test_helper"

class Finance::ForecastControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    sign_in @user
  end

  test "viewing the forecast captures a snapshot and shows the feedback prompt" do
    get finance_forecast_path(days: 30, engine: "linear")
    assert_response :success
    assert_equal 1, Finance::ForecastSnapshot.for_user(@user).count
    assert_select "#forecast-feedback"
  end

  test "viewing the same forecast again the same day reuses the snapshot" do
    get finance_forecast_path(days: 30, engine: "linear")
    get finance_forecast_path(days: 30, engine: "linear")
    assert_equal 1, Finance::ForecastSnapshot.for_user(@user).count
  end

  test "an invalid scenario falls back without creating a snapshot" do
    get finance_forecast_path(days: 9999)
    assert_response :unprocessable_entity
    assert_equal 0, Finance::ForecastSnapshot.for_user(@user).count
  end
end
