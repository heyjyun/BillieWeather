require "test_helper"

class FinanceForecastPerformanceTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @snapshot_counter = 0
  end

  # Each call needs a distinct (generated_on, days, engine, adjustments) tuple (the snapshot table's
  # own uniqueness guard against duplicate same-day forecasts), so every call backdates one day further.
  def snapshot(days: 30)
    @snapshot_counter += 1
    Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: Date.current - 40 - @snapshot_counter,
      days: days, requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
  end

  def outcome(**overrides)
    horizon_days = overrides[:horizon_days] || 30
    Finance::ForecastOutcome.create!({
      user: @user, forecast_snapshot: snapshot(days: horizon_days), state: "verified", evaluated_at: Time.current,
      horizon_days: horizon_days, currency: "USD",
      predicted_ending_balance: "1150", actual_ending_balance: "1150", balance_error: "0",
      predicted_inflows: "600", actual_inflows: "600", predicted_outflows: "450", actual_outflows: "450", error_causes: []
    }.merge(overrides))
  end

  test "an empty performance summary reports zero verified outcomes" do
    summary = Finance::ForecastPerformance.summarize(@user)
    assert_equal 0, summary[:verified_count]
    assert_equal 0, summary[:by_horizon][30][:verified_count]
    assert_empty summary[:error_attribution]
  end

  test "horizon metrics compute mean absolute error and signed bias from verified outcomes only" do
    outcome(horizon_days: 30, balance_error: "100", actual_ending_balance: "1250")
    outcome(horizon_days: 30, balance_error: "-50", actual_ending_balance: "1100")
    outcome(horizon_days: 30, state: "pending", balance_error: "99999") # must not pollute the statistics

    metrics = Finance::ForecastPerformance.horizon_metrics(@user, 30)
    assert_equal 2, metrics[:verified_count]
    assert_equal BigDecimal("75.0"), metrics[:mean_absolute_error] # (100 + 50) / 2
    assert_equal BigDecimal("25.0"), metrics[:signed_bias] # (100 - 50) / 2
  end

  test "percentage error excludes rows whose actual balance is too close to zero" do
    outcome(horizon_days: 30, balance_error: "10", actual_ending_balance: "0.50")
    outcome(horizon_days: 30, balance_error: "10", actual_ending_balance: "100")

    metrics = Finance::ForecastPerformance.horizon_metrics(@user, 30)
    assert_equal 1, metrics[:percentage_evaluable_count]
  end

  test "different horizons are reported separately, never combined" do
    outcome(horizon_days: 30)
    outcome(horizon_days: 60)
    summary = Finance::ForecastPerformance.summarize(@user)
    assert_equal 1, summary[:by_horizon][30][:verified_count]
    assert_equal 1, summary[:by_horizon][60][:verified_count]
    assert_equal 0, summary[:by_horizon][90][:verified_count]
  end

  test "error attribution counts each cause across verified outcomes" do
    outcome(error_causes: ["unexpected_income"])
    outcome(error_causes: ["unexpected_income", "missing_account_data"])
    outcome(state: "pending", error_causes: ["unexpected_expense"]) # excluded: not verified

    attribution = Finance::ForecastPerformance.error_attribution(@user).index_by { |row| row[:cause] }
    assert_equal 2, attribution["unexpected_income"][:count]
    assert_equal 1, attribution["missing_account_data"][:count]
    refute attribution.key?("unexpected_expense")
  end
end
