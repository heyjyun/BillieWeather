require "test_helper"

class FinanceForecastReconciliationTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    @statement = Finance::Statement.create!(user: @user, filename: "test.csv", currency: "USD", sha256: "a" * 64, transaction_count: 1)
  end

  def transaction(amount, date, category: "Income", excluded: false)
    Finance::Transaction.create!(user: @user, statement: @statement, booked_on: date, description: "Test", amount: amount,
      category: category, excluded: excluded)
  end

  def build_snapshot(generated_on:, days: 30, daily_income: "20", daily_expenses: "15", **overrides)
    Finance::ForecastSnapshot.create!({
      user: @user, generated_at: generated_on.to_time, generated_on: generated_on, days: days, requested_engine: "linear",
      method: "linear", currency: "USD", starting_balance: "1000", balance_available: true, balance_complete: true,
      has_history: true, daily_income: daily_income, daily_expenses: daily_expenses, data_readiness: "ready"
    }.merge(overrides))
  end

  test "insufficient_data when nothing was booked after the snapshot's own start date" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40)
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_equal "insufficient_data", outcome.state
      assert_nil outcome.coverage_through
    end
  end

  test "partially_observed when coverage stops short of the horizon's end" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40)
      transaction("300", snapshot.generated_on + 5)
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_equal "partially_observed", outcome.state
      assert_equal snapshot.generated_on + 5, outcome.coverage_through
    end
  end

  test "verified with a matched signed bias and no attributed cause when actual tracks the forecast" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40)
      # 30 days * (20 income - 15 expense) = predicted net 150, matched exactly below.
      transaction("600", snapshot.ending_on)
      transaction("-450", snapshot.generated_on + 1)
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_equal "verified", outcome.state
      assert_equal snapshot.ending_on, outcome.coverage_through
      assert_equal BigDecimal(600), outcome.predicted_inflows
      assert_equal BigDecimal(450), outcome.predicted_outflows
      assert_equal BigDecimal(1150), outcome.predicted_ending_balance
      assert_equal BigDecimal(1150), outcome.actual_ending_balance
      assert_equal BigDecimal(0), outcome.balance_error
      assert_empty outcome.error_causes
    end
  end

  test "a large income surprise is attributed to unexpected_income, not model_estimation_error" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40)
      transaction("900", snapshot.ending_on) # predicted 600, +300 over the attribution threshold
      transaction("-450", snapshot.generated_on + 1) # matches predicted outflows exactly
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_equal "verified", outcome.state
      assert_equal ["unexpected_income"], outcome.error_causes
      assert_equal BigDecimal(300), outcome.actual_ending_balance - outcome.predicted_ending_balance
    end
  end

  test "missing_account_data is attributed whenever the snapshot itself had no usable balance" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40, balance_available: false, starting_balance: nil)
      transaction("600", snapshot.ending_on)
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_includes outcome.error_causes, "missing_account_data"
      assert_nil outcome.predicted_ending_balance
      assert_nil outcome.actual_ending_balance
    end
  end

  test "a snapshot generated today is pending, not insufficient_data" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current)
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_equal "pending", outcome.state
      assert_nil outcome.coverage_through
    end
  end

  test "run reconciles every eligible snapshot across users and is idempotent once verified" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      due = build_snapshot(generated_on: Date.current - 40)
      transaction("600", due.ending_on)
      transaction("-450", due.generated_on + 1)
      not_yet_started = build_snapshot(generated_on: Date.current, days: 30)

      reconciled = Finance::ForecastReconciliation.run
      assert_equal 2, reconciled
      assert_equal "verified", due.reload.outcome.state
      assert_equal "pending", not_yet_started.reload.outcome.state

      reconciled_again = Finance::ForecastReconciliation.run
      assert_equal 1, reconciled_again # only the still-pending one is eligible again
    end
  end
end
