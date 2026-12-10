require "test_helper"
require "support/billie_credits_helpers"

# BillieCredits::MaintenanceJob / Maintenance: hold reaper, grant expiry, reconciliation. Synthetic wallets only.
class BillieCredits::MaintenanceJobTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  A = BillieCredits::Accounting

  setup do
    BillieCredits::PolicyStore.reset!
    @user = create(:onboarded_user)
    @previous = BillieCredits::MaintenanceJob.queue_adapter
  end

  teardown do
    BillieCredits::MaintenanceJob.queue_adapter = @previous
    BillieCredits::PolicyStore.reset!
  end

  test "expires overdue holds, reconciles, and a second run changes nothing" do
    A.grant!(user: @user, source: "promotional", units: 30, idempotency_key: "g")
    A.reserve!(user: @user, units: 10, feature: "insight.generate", idempotency_key: "r1", ttl_seconds: 60)
    A.reserve!(user: @user, units: 5, feature: "insight.generate", idempotency_key: "r2", ttl_seconds: 3600)
    travel_to 10.minutes.from_now
    result = BillieCredits::MaintenanceJob.perform_now
    assert_equal "ok", result[:status]
    assert_equal 1, result[:holds][:expired]
    assert_equal({wallets: 1, ok: true, failure_count: 0, failures: []}, result[:reconciliation])
    assert_equal [25, 5], balance(@user).values_at(:available, :reserved)
    entries = BillieCredits::Entry.count
    again = BillieCredits::MaintenanceJob.perform_now
    assert_equal 0, again[:holds][:expired]
    assert_equal entries, BillieCredits::Entry.count
    assert_nothing_raised { JSON.generate(result) }
  end

  test "does nothing while the feature flag is off" do
    A.grant!(user: @user, source: "promotional", units: 30, idempotency_key: "g")
    A.reserve!(user: @user, units: 10, feature: "insight.generate", idempotency_key: "r1", ttl_seconds: 60)
    travel_to 10.minutes.from_now
    BillieCredits::Feature.stub(:enabled?, false) do
      assert_equal({status: "disabled"}, BillieCredits::MaintenanceJob.perform_now)
    end
    assert_equal 1, BillieCredits::Reservation.held.count
  end

  test "sweeps units stranded on a closed grant by the earlier behaviour" do
    grant = BillieCredits::Grant.find_by!(public_id: A.grant!(user: @user, source: "promotional", units: 30, idempotency_key: "g")["grant_id"])
    A.revoke_grant!(user: @user, grant_id: grant.public_id, idempotency_key: "rv")
    # What the pre-fix release left behind: a release line that put units back on the revoked grant.
    grant.update_columns(available_units: 12, revoked_units: 18)
    assert_includes BillieCredits::Reconciliation.check(grant.wallet)[:violations].map { |v| v[:invariant] }, "stranded_units"
    result = BillieCredits::Maintenance.call
    assert_equal 1, result[:closed_grants_swept]
    assert_equal [0, 30], grant.reload.values_at(:available_units, :revoked_units)
    assert_equal 0, BillieCredits::Maintenance.call[:closed_grants_swept]
  end

  test "a reconciliation mismatch fails the run: the original error under the inline adapter, a retry under a real queue" do
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    BillieCredits::Grant.last.update_columns(available_units: 9, consumed_units: 1)
    BillieCredits::MaintenanceJob.queue_adapter = ActiveJob::QueueAdapters::InlineAdapter.new
    error = assert_raises(BillieCredits::MaintenanceJob::Partial) { BillieCredits::MaintenanceJob.perform_later }
    assert_match(/"failure_count":1/, error.message)
    BillieCredits::MaintenanceJob.queue_adapter = :test
    adapter = BillieCredits::MaintenanceJob.queue_adapter
    assert_nothing_raised { BillieCredits::MaintenanceJob.new.perform_now }
    assert_equal 1, adapter.enqueued_jobs.size
    assert adapter.enqueued_jobs.first[:at].present?
  end

  test "reconciliation reports overdue holds, lines missing from an operation and unbalanced projections" do
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    A.reserve!(user: @user, units: 4, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 60)
    wallet = BillieCredits::Wallet.find_by!(user: @user)
    assert BillieCredits::Reconciliation.check(wallet)[:ok]
    assert BillieCredits::Reconciliation.check(wallet, now: 30.minutes.from_now)[:ok], "inside the grace period"
    late = BillieCredits::Reconciliation.check(wallet, now: 2.hours.from_now)
    assert_equal %w[overdue_hold], late[:violations].map { |v| v[:invariant] }
    wallet.operations.create!(kind: "reserve", idempotency_key: "orphan", request_digest: "0" * 64, created_at: Time.current)
    assert_includes BillieCredits::Reconciliation.check(wallet)[:violations].map { |v| v[:invariant] }, "operation_without_lines"
    all = BillieCredits::Reconciliation.check_all
    assert_equal [1, false, 1, false], all.values_at(:wallets, :ok, :failure_count, :truncated)
  end

  test "check_all covers every wallet and says when a limit cut it short" do
    3.times { |i| A.grant!(user: create(:onboarded_user), source: "promotional", units: 5, idempotency_key: "g#{i}") }
    assert_equal [3, true, false], BillieCredits::Reconciliation.check_all.values_at(:wallets, :ok, :truncated)
    assert_equal [2, true, true], BillieCredits::Reconciliation.check_all(limit: 2).values_at(:wallets, :ok, :truncated)
  end
end
