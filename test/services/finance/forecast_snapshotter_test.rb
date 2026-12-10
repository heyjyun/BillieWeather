require "test_helper"

class FinanceForecastSnapshotterTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  def forecast(**overrides)
    {
      currency: "USD", fx_snapshot_id: nil, current_balance: BigDecimal(1000), projected_balance: BigDecimal(1150),
      balance_available: true, balance_complete: true, daily_income: BigDecimal(20), daily_expenses: BigDecimal(15),
      history_days: 90, days: 30, has_history: true, method: :linear, requested_engine: :linear, model_notice: nil,
      income_adjustment: BigDecimal(0), expense_adjustment: BigDecimal(0),
      points: [{date: Date.current, balance: BigDecimal(1000)}], assumptions: ["Example."]
    }.merge(overrides)
  end

  test "captures a new snapshot with the expected attributes" do
    snapshot = Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast)
    assert snapshot.persisted?
    assert_equal "linear", snapshot.requested_engine
    assert_equal BigDecimal(1000), snapshot.starting_balance
    assert_equal "ready", snapshot.data_readiness
  end

  test "reuses the same snapshot for the same day and request shape instead of duplicating" do
    first = Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast)
    second = Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(projected_balance: BigDecimal(9999)))
    assert_equal first.id, second.id
    assert_equal 1, Finance::ForecastSnapshot.for_user(@user).count
  end

  test "a different horizon captures a distinct snapshot" do
    Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast)
    Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(days: 60))
    assert_equal 2, Finance::ForecastSnapshot.for_user(@user).count
  end

  test "data readiness reflects balance availability, completeness and staleness" do
    insufficient = Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(balance_available: false), balance_age_days: nil)
    assert_equal "insufficient", insufficient.data_readiness

    partial = Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(balance_complete: false, days: 60))
    assert_equal "partial", partial.data_readiness

    outdated = Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(days: 90), balance_age_days: 10)
    assert_equal "outdated", outdated.data_readiness
  end

  test "past the day's limit a new shape is not preserved, while a shape already kept is still reused (N-PERF-3)" do
    limit = Finance::ForecastSnapshotter::DAILY_LIMIT
    first = Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(income_adjustment: BigDecimal(0)))
    (1...limit).each { |i| Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(income_adjustment: BigDecimal(i))) }
    assert_equal limit, Finance::ForecastSnapshot.for_user(@user).count

    assert_nil Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(income_adjustment: BigDecimal(limit)))
    assert_equal limit, Finance::ForecastSnapshot.for_user(@user).count
    assert_equal first.id, Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast(income_adjustment: BigDecimal(0))).id

    other = create(:onboarded_user)
    assert Finance::ForecastSnapshotter.capture!(user: other, forecast: forecast).persisted?, "the limit is per person"
  end
end
