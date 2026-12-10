require "test_helper"

# VL2-E checks for 53de9713 (forecast snapshot DAILY_LIMIT). Copy into test/integration/ of an export.
class ForecastSnapshotCapVl2eTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  test "past the cap the page still renders the forecast, preserves nothing new, and a kept shape keeps its snapshot" do
    limit = Finance::ForecastSnapshotter::DAILY_LIMIT
    limit.times { |i| get finance_forecast_path(income_adjustment: i) ; assert_response :success }
    assert_equal limit, Finance::ForecastSnapshot.for_user(@user).count

    get finance_forecast_path(income_adjustment: 77)
    assert_response :success
    assert_equal limit, Finance::ForecastSnapshot.for_user(@user).count, "no 25th shape"

    get finance_forecast_path(income_adjustment: 3)
    assert_response :success
    assert_equal limit, Finance::ForecastSnapshot.for_user(@user).count

    # Another day starts a fresh allowance.
    travel 1.day do
      get finance_forecast_path(income_adjustment: 77)
      assert_response :success
      assert_equal limit + 1, Finance::ForecastSnapshot.for_user(@user).count
    end
  end

  test "retention never removes a recent snapshot or one with feedback, and only with apply" do
    s_old = Finance::ForecastSnapshotter.capture!(user: @user, forecast: {
      currency: "USD", fx_snapshot_id: nil, current_balance: BigDecimal(1000), projected_balance: BigDecimal(1150),
      balance_available: true, balance_complete: true, daily_income: BigDecimal(20), daily_expenses: BigDecimal(15),
      history_days: 90, days: 30, has_history: true, method: :linear, requested_engine: :linear, model_notice: nil,
      income_adjustment: BigDecimal(0), expense_adjustment: BigDecimal(0), points: [], assumptions: []
    })
    s_old.update_columns(generated_on: Date.current - 500)
    report = Finance::ForecastSnapshotRetention.run(apply: false)
    assert_equal 1, report[:eligible]
    assert_equal 0, report[:deleted]
    assert Finance::ForecastSnapshot.exists?(s_old.id)
    assert_equal 0, Finance::ForecastSnapshotRetention.run(apply: true, as_of: Date.current - 200)[:deleted], "younger than KEEP_DAYS at as_of"
    assert_equal 1, Finance::ForecastSnapshotRetention.run(apply: true)[:deleted]
    refute Finance::ForecastSnapshot.exists?(s_old.id)
  end
end
