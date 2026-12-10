require "test_helper"

# Forecast snapshot retention (N-PERF-3, WS11): what may be removed, what is always kept, and that removal takes the
# snapshot's assumptions and outcome with it. Synthetic data only.
class Finance::ForecastSnapshotRetentionTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @today = Date.new(2026, 12, 10)
  end

  def snapshot(days_ago, user: @user, days: 30)
    Finance::ForecastSnapshot.create!(user: user, generated_at: (@today - days_ago).to_time, generated_on: @today - days_ago, days: days,
      requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
  end

  def outcome(snapshot)
    Finance::ForecastOutcome.create!(user: snapshot.user, forecast_snapshot: snapshot, state: "verified", evaluated_at: Time.current,
      horizon_days: snapshot.days, currency: "USD", predicted_ending_balance: "1150", actual_ending_balance: "1200", balance_error: "50",
      predicted_inflows: "600", actual_inflows: "650", predicted_outflows: "450", actual_outflows: "450", error_causes: [])
  end

  def prunable_ids = Finance::ForecastSnapshotRetention.prunable(as_of: @today).pluck(:id)

  test "only snapshots older than the retention window are prunable, oldest first" do
    keep_days = Finance::ForecastSnapshotRetention::KEEP_DAYS
    young = snapshot(keep_days)
    old = snapshot(keep_days + 1)
    older = snapshot(keep_days + 30)
    assert_equal [older.id, old.id], prunable_ids
    assert_not_includes prunable_ids, young.id
  end

  test "a snapshot with the person's feedback is kept" do
    old = snapshot(500)
    Finance::ForecastFeedback.create!(user: @user, forecast_snapshot: old, rating: "too_conservative")
    assert_empty prunable_ids
  end

  test "a snapshot whose outcome is evidence of a learned forecast pattern is kept; other old outcomes go" do
    evidence_snapshot = snapshot(500)
    evidence_outcome = outcome(evidence_snapshot)
    plain = snapshot(501)
    outcome(plain)
    key = Finance::ForecastPatterns::ALL_KEYS.first
    @user.with_lock { Finance::Knowledge.record_pattern(@user, key, "active", "evaluation", [evidence_outcome.id]) }
    assert_equal [plain.id], prunable_ids
  end

  test "run reports without deleting unless applied, then deletes with assumptions and outcomes" do
    old = snapshot(500)
    other = snapshot(450, user: create(:onboarded_user))
    outcome(old)
    kept = snapshot(10)
    report = Finance::ForecastSnapshotRetention.run(as_of: @today)
    assert_equal({eligible: 2, deleted: 0}, report)
    assert_equal 3, Finance::ForecastSnapshot.count

    result = Finance::ForecastSnapshotRetention.run(apply: true, as_of: @today)
    assert_equal({eligible: 2, deleted: 2}, result)
    assert_equal [kept.id], Finance::ForecastSnapshot.pluck(:id)
    assert_equal 0, Finance::ForecastOutcome.where(forecast_snapshot_id: [old.id, other.id]).count
  end

  test "the limit caps one run, and batches continue until it is reached" do
    5.times { |i| snapshot(500 + i) }
    stub_const(Finance::ForecastSnapshotRetention, :BATCH, 2) do
      assert_equal({eligible: 5, deleted: 3}, Finance::ForecastSnapshotRetention.run(apply: true, as_of: @today, limit: 3))
    end
    assert_equal 2, Finance::ForecastSnapshot.count
    assert_equal({eligible: 2, deleted: 2}, Finance::ForecastSnapshotRetention.run(apply: true, as_of: @today))
  end

  private

  def stub_const(mod, name, value)
    original = mod.const_get(name)
    mod.send(:remove_const, name)
    mod.const_set(name, value)
    yield
  ensure
    mod.send(:remove_const, name)
    mod.const_set(name, original)
  end
end
