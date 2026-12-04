require "test_helper"

# Data Loop D/E (docs/architecture/cash-flow-forecast-2.md): promotes a pattern across this person's
# own verified Finance::ForecastOutcome rows into an active, auditable, reversible learned correction,
# reusing Finance::Knowledge/Finance::KnowledgeRevision/Finance::LearningScope — not a second learning
# engine. See test/integration/finance_forecast_learning_loop_test.rb for the full
# prediction -> outcome -> promotion -> changed-forecast demonstration this module exists to support.
class FinanceForecastPatternsTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @offset = 0
  end

  # predicted_inflows 600 + predicted_outflows 450 => turnover 1050 => tolerance threshold 105
  # (Finance::ForecastReconciliation::TOLERANCE_RATIO). balance_error: 300 safely exceeds it with a
  # clean 300 / 30 horizon_days = 10/day; balance_error: 1 stays comfortably within it.
  def outcome(balance_error:, income_adjustment: 0, expense_adjustment: 0, horizon_days: 30)
    @offset += 1
    generated_on = Date.current - 40 - @offset
    snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: generated_on.to_time, generated_on: generated_on,
      days: horizon_days, requested_engine: "linear", method: "linear", currency: "USD", income_adjustment: income_adjustment,
      expense_adjustment: expense_adjustment, starting_balance: "1000", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
    Finance::ForecastOutcome.create!(user: @user, forecast_snapshot: snapshot, state: "verified", evaluated_at: Time.current,
      coverage_through: generated_on + horizon_days, horizon_days: horizon_days, currency: "USD",
      predicted_inflows: "600", predicted_outflows: "450", predicted_net_cash_flow: "150",
      actual_inflows: "600", actual_outflows: "450", actual_net_cash_flow: "150",
      predicted_ending_balance: "1150", actual_ending_balance: (BigDecimal(1150) + balance_error).to_s,
      balance_error: balance_error.to_s)
  end

  test "promote! does nothing from fewer than three qualifying outcomes — no fabricated knowledge" do
    2.times { outcome(balance_error: 300) }
    Finance::ForecastPatterns.promote!(@user)
    assert_nil Finance::ForecastPatterns.daily_bias(@user)
    assert_nil Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE)
  end

  test "promote! activates a daily bias from three consistent, tolerance-exceeding outcomes" do
    3.times { outcome(balance_error: 300) }
    Finance::ForecastPatterns.promote!(@user)
    row = Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE)
    assert_equal "active", row.state
    assert_equal 3, row.evidence.size
    bias = Finance::ForecastPatterns.daily_bias(@user)
    refute_nil bias
    assert_equal BigDecimal(10), bias # 300 / 30 horizon days
  end

  test "small gaps within tolerance never promote anything" do
    3.times { outcome(balance_error: 1) }
    Finance::ForecastPatterns.promote!(@user)
    assert_nil Finance::ForecastPatterns.daily_bias(@user)
  end

  test "inconsistent direction across the three most recent outcomes promotes nothing" do
    outcome(balance_error: 300)
    outcome(balance_error: -300)
    outcome(balance_error: 300)
    Finance::ForecastPatterns.promote!(@user)
    assert_nil Finance::ForecastPatterns.daily_bias(@user)
  end

  test "a later contradicting run of outcomes revokes a previously active pattern and activates the other" do
    3.times { outcome(balance_error: 300) }
    Finance::ForecastPatterns.promote!(@user)
    assert_equal "active", Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE).state
    3.times { outcome(balance_error: -300) }
    Finance::ForecastPatterns.promote!(@user)
    assert_equal "revoked", Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE).state
    assert_equal "active", Finance::Knowledge.head(@user, Finance::ForecastPatterns::OVERESTIMATE).state
    assert_equal BigDecimal(-10), Finance::ForecastPatterns.daily_bias(@user)
  end

  test "reject! immediately revokes the active pattern and it is never auto-restored from the same old evidence" do
    3.times { outcome(balance_error: 300) }
    Finance::ForecastPatterns.promote!(@user)
    Finance::ForecastPatterns.reject!(@user)
    assert_equal "revoked", Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE).state
    assert_nil Finance::ForecastPatterns.daily_bias(@user)
    Finance::ForecastPatterns.promote!(@user)
    assert_equal "revoked", Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE).state, "no fresh evidence arrived, so it must stay off"
    # Fresh evidence (a new outcome shifting the most-recent-3 window) can re-promote it.
    outcome(balance_error: 300)
    Finance::ForecastPatterns.promote!(@user)
    assert_equal "active", Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE).state
  end

  test "baseline and scenario scopes learn independently from each other" do
    3.times { outcome(balance_error: 300) }
    3.times { outcome(balance_error: -300, income_adjustment: 10) }
    Finance::ForecastPatterns.promote!(@user)
    assert_equal BigDecimal(10), Finance::ForecastPatterns.daily_bias(@user)
    assert_equal BigDecimal(-10), Finance::ForecastPatterns.scenario_daily_bias(@user)
  end

  test "summary reports an honest none/evidence_count/state per key, never a fabricated number" do
    summary = Finance::ForecastPatterns.summary(@user)
    assert_equal "none", summary[Finance::ForecastPatterns::UNDERESTIMATE][:state]
    assert_nil summary[Finance::ForecastPatterns::UNDERESTIMATE][:daily_bias]
    3.times { outcome(balance_error: 300) }
    Finance::ForecastPatterns.promote!(@user)
    summary = Finance::ForecastPatterns.summary(@user)
    assert_equal "active", summary[Finance::ForecastPatterns::UNDERESTIMATE][:state]
    assert_equal BigDecimal(10), summary[Finance::ForecastPatterns::UNDERESTIMATE][:daily_bias]
  end

  test "restorable? agrees with a currently active row and disagrees once the direction reverses" do
    3.times { outcome(balance_error: 300) }
    Finance::ForecastPatterns.promote!(@user)
    row = Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE)
    assert Finance::ForecastPatterns.restorable?(@user, row)
    row.evidence.each { |id| Finance::ForecastOutcome.find(id).update_column(:balance_error, "-300") }
    refute Finance::ForecastPatterns.restorable?(@user, row)
  end

  test "Finance::Knowledge.restore_through! can roll back past a forecast-pattern revision without raising" do
    3.times { outcome(balance_error: 300) }
    Finance::ForecastPatterns.promote!(@user)
    checkpoint = @user.reload.finance_knowledge_version
    Finance::ForecastPatterns.reject!(@user)
    assert_nothing_raised { Finance::Knowledge.restore_through!(@user, checkpoint) }
    assert_equal "active", Finance::Knowledge.head(@user, Finance::ForecastPatterns::UNDERESTIMATE).state
  end
end
