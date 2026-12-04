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

  # Data Loop B: a recurring rule's future occurrence becomes a confirmable assumption on the same view.
  test "viewing the forecast builds assumptions for upcoming recurring occurrences" do
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    Finance::RecurringRule.create!(user: @user, name: "Rent", frequency: "monthly", start_on: @user.finance_today + 3,
      template: {"kind" => "expense", "amount" => "100", "account_id" => checking.id.to_s})
    get finance_forecast_path(days: 30, engine: "linear")
    assert_response :success
    assumption = Finance::ForecastAssumption.for_user(@user).sole
    assert_equal "recurring_occurrence", assumption.kind
    assert_select "#forecast-assumptions"
  end
end
