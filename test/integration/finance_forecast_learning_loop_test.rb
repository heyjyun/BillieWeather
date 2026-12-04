require "test_helper"

# Data Loop D/E end-to-end demonstration (docs/architecture/cash-flow-forecast-2.md): persisting
# feedback rows alone is not "learning". This test drives the real pipeline -- a forecast prediction
# is captured as an immutable Finance::ForecastSnapshot, an actual outcome is recorded on the ledger,
# Finance::ForecastReconciliation (the one real evaluation + learning worker) evaluates it into a
# Finance::ForecastOutcome and promotes a Finance::Knowledge pattern through Finance::ForecastPatterns
# (reusing BAIE's existing versioned/auditable/reversible infrastructure -- not a second learning
# engine), and a brand-new Finance::CashFlowForecast computed afterwards is demonstrably different
# because of it. A second test asserts the system never fabricates a calibration claim when there is
# not yet enough evidence to learn anything.
class FinanceForecastLearningLoopTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    Finance::Profile.create!(user: @user, current_balance: "1000", balance_source: "manual")
    @statement = Finance::Statement.create!(user: @user, filename: "history.csv", currency: "USD", sha256: "b" * 64, transaction_count: 1)
  end

  def transaction(amount, date)
    Finance::Transaction.create!(user: @user, statement: @statement, booked_on: date, description: "History",
      amount: amount, category: "Income", excluded: false)
  end

  # Prediction: daily_income 20 / daily_expenses 15 over 30 days => predicted net cash flow 150,
  # predicted ending balance 1150 (starting_balance 1000). This mirrors exactly what
  # Finance::CashFlowForecast itself would have captured through Finance::ForecastSnapshotter on that
  # day -- the fixture only backdates `generated_on` the same way test/services/finance/
  # forecast_reconciliation_test.rb does, since Finance::ForecastSnapshotter always stamps `today`.
  def predicted_forecast_snapshot(generated_on:)
    Finance::ForecastSnapshot.create!(user: @user, generated_at: generated_on.to_time, generated_on: generated_on, days: 30,
      requested_engine: "linear", method: "linear", currency: "USD", starting_balance: "1000", balance_available: true,
      balance_complete: true, has_history: true, daily_income: "20", daily_expenses: "15", data_readiness: "ready")
  end

  test "a prediction's recorded outcome is evaluated, promoted by the real reconciliation worker, and changes a later forecast" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      # Step 1: three predictions were made in the past, spaced 40 days apart so their 30-day
      # horizons never overlap -- each outcome's actual_flows must reflect only its own window.
      snapshots = Array.new(3) { |i| predicted_forecast_snapshot(generated_on: Date.current - 40 - (i * 40)) }

      # Step 2: the actual outcome -- real ledger transactions, not a fabricated number -- consistently
      # beat each prediction by 300 over its own 30-day horizon (predicted inflow 600, actual 900;
      # predicted outflow 450, matched exactly), a 10/day underestimate that clears the reconciliation
      # tolerance (Finance::ForecastReconciliation::TOLERANCE_RATIO/TOLERANCE_ABSOLUTE).
      snapshots.each do |snapshot|
        transaction("900", snapshot.ending_on)
        transaction("-450", snapshot.generated_on + 1)
      end

      # A forecast computed right now, before any evaluation has happened, carries no learned bias yet.
      unadjusted = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
      assert_nil unadjusted[:learned_daily_bias]

      # Step 3: Finance::ForecastReconciliation.run is the one real evaluation + learning worker. It
      # both reconciles every due snapshot into a verified Finance::ForecastOutcome AND promotes
      # Finance::Knowledge for any user whose outcome just reached a terminal state -- no separate
      # "learning job" exists or should exist.
      reconciled = Finance::ForecastReconciliation.run
      assert_equal 3, reconciled
      assert_equal 3, Finance::ForecastOutcome.where(user: @user, state: "verified").count

      bias = Finance::ForecastPatterns.daily_bias(@user)
      assert_equal BigDecimal(10), bias
      row = Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE)
      assert_equal "active", row.state
      assert_equal 3, row.evidence.size
      assert_equal row.evidence.sort, Finance::ForecastOutcome.where(user: @user).pluck(:id).sort

      # Step 4: a brand-new forecast, computed with the exact same ledger and parameters as `unadjusted`
      # (nothing posted between the two calls -- reconciliation only reads outcomes/snapshots), is a
      # genuinely different projection because of what was learned.
      adjusted = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
      assert_equal BigDecimal(10), adjusted[:learned_daily_bias]

      day_five_unadjusted = unadjusted[:points].find { |point| point[:date] == Date.current + 5 }.fetch(:balance)
      day_five_adjusted = adjusted[:points].find { |point| point[:date] == Date.current + 5 }.fetch(:balance)
      assert_equal (day_five_unadjusted + BigDecimal(50)).round(2), day_five_adjusted # 10/day learned correction * 5 days
      today_point_adjusted = adjusted[:points].find { |point| point[:date] == Date.current }.fetch(:balance)
      today_point_unadjusted = unadjusted[:points].find { |point| point[:date] == Date.current }.fetch(:balance)
      assert_equal today_point_unadjusted, today_point_adjusted, "day 0 is the known starting balance, never adjusted"

      # Feedback withdrawal (Loop D honesty guarantee): rejecting the pattern removes the effect from
      # the very next forecast, and it stays off until genuinely new evidence arrives.
      Finance::ForecastPatterns.reject!(@user)
      withdrawn = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
      assert_nil withdrawn[:learned_daily_bias]
    end
  end

  test "insufficient evidence never fabricates a calibration claim" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshots = Array.new(2) { |i| predicted_forecast_snapshot(generated_on: Date.current - 40 - (i * 40)) }
      snapshots.each do |snapshot|
        transaction("900", snapshot.ending_on)
        transaction("-450", snapshot.generated_on + 1)
      end

      reconciled = Finance::ForecastReconciliation.run
      assert_equal 2, reconciled
      assert_equal 2, Finance::ForecastOutcome.where(user: @user, state: "verified").count

      assert_nil Finance::ForecastPatterns.daily_bias(@user)
      assert_nil Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE)
      summary = Finance::ForecastPatterns.summary(@user)
      assert_equal "none", summary[Finance::ForecastPatterns::UNDERESTIMATE][:state]
      assert_nil summary[Finance::ForecastPatterns::UNDERESTIMATE][:daily_bias]

      forecast = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
      assert_nil forecast[:learned_daily_bias]
    end
  end
end
