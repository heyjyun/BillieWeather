require "test_helper"

class FinanceForecastReconciliationTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    @statement = Finance::Statement.create!(user: @user, filename: "test.csv", currency: "USD", sha256: "a" * 64, transaction_count: 1)
  end

  def transaction(amount, date, category: "Income", excluded: false, recurring_rule_id: nil, recurring_on: nil)
    Finance::Transaction.create!(user: @user, statement: @statement, booked_on: date, description: "Test", amount: amount,
      category: category, excluded: excluded, recurring_rule_id: recurring_rule_id, recurring_on: recurring_on)
  end

  def assumption(snapshot, expected_on:, kind: "recurring_occurrence", source_kind: "recurring_rule", source_id: 1, expected_amount: "100.00", **overrides)
    Finance::ForecastAssumption.create!({user: @user, forecast_snapshot: snapshot, kind: kind, source_kind: source_kind, source_id: source_id,
                                         expected_on: expected_on, expected_amount: expected_amount, currency: "USD"}.merge(overrides))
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

  # Data Loop B event-level attribution (see Finance::ForecastAssumption / the module doc above).
  test "payment_delay is attributed when a matched recurring occurrence posts well after it was expected" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40)
      rule = Finance::RecurringRule.create!(user: @user, name: "Rent", frequency: "monthly", start_on: snapshot.generated_on)
      expected_on = snapshot.generated_on + 5
      assumption(snapshot, source_id: rule.id, expected_on: expected_on, expected_amount: "100.00")
      transaction("600", snapshot.ending_on)
      transaction("-100", expected_on + 10, recurring_rule_id: rule.id, recurring_on: expected_on) # posted 10 days late
      transaction("-350", snapshot.generated_on + 1)
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_equal "verified", outcome.state
      assert_includes outcome.error_causes, "payment_delay"
      assert_equal "matched", Finance::ForecastAssumption.for_user(@user).sole.status
    end
  end

  test "payment_amount_difference is attributed when a matched occurrence's amount differs materially" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40)
      rule = Finance::RecurringRule.create!(user: @user, name: "Rent", frequency: "monthly", start_on: snapshot.generated_on)
      expected_on = snapshot.generated_on + 5
      assumption(snapshot, source_id: rule.id, expected_on: expected_on, expected_amount: "100.00")
      transaction("600", snapshot.ending_on)
      transaction("-160", expected_on, recurring_rule_id: rule.id, recurring_on: expected_on) # 60 more than expected
      transaction("-290", snapshot.generated_on + 1)
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_includes outcome.error_causes, "payment_amount_difference"
    end
  end

  test "incorrect_recurring_pattern is attributed when a disputed occurrence never materializes" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40)
      rule = Finance::RecurringRule.create!(user: @user, name: "Gym", frequency: "monthly", start_on: snapshot.generated_on)
      expected_on = snapshot.generated_on + 5
      assumption(snapshot, source_id: rule.id, expected_on: expected_on, expected_amount: "50.00",
        status: "disputed", dispute_reason: "wont_happen", disputed_at: Time.current)
      transaction("600", snapshot.ending_on)
      transaction("-450", snapshot.generated_on + 1)
      outcome = Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_includes outcome.error_causes, "incorrect_recurring_pattern"
      assert_equal "disputed", Finance::ForecastAssumption.for_user(@user).sole.status, "never matched, so the dispute stands"
    end
  end

  test "an expected_collection assumption is matched against its receivable payment's ledger transaction" do
    travel_to Time.zone.local(2026, 12, 3, 12) do
      snapshot = build_snapshot(generated_on: Date.current - 40)
      customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
      invoice = Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: "100.00", currency: "USD",
        issued_on: snapshot.generated_on - 10, due_on: snapshot.generated_on + 5)
      expected_on = snapshot.generated_on + 5
      assumption(snapshot, kind: "expected_collection", source_kind: "receivable_invoice", source_id: invoice.id,
        expected_on: expected_on, expected_amount: "100.00")
      paid = transaction("100.00", expected_on)
      transaction("500", snapshot.ending_on)
      transaction("-450", snapshot.generated_on + 1)
      invoice.record_payment!(amount: "100.00", received_on: expected_on, ledger_transaction_id: paid.id)
      Finance::ForecastReconciliation.reconcile!(snapshot)
      assert_equal "matched", Finance::ForecastAssumption.for_user(@user).find_by(kind: "expected_collection").status
    end
  end
end
