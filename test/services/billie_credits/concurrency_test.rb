require "test_helper"
require "support/billie_credits_helpers"

# Real concurrency: no wrapping test transaction, each thread uses its own database connection, and a
# barrier releases them together. The wallet and membership row locks must serialize them.
class BillieCredits::ConcurrencyTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  self.use_transactional_tests = false

  setup { BillieCredits::PolicyStore.reset! }

  teardown do
    tables = %w[billie_credit_entries billie_credit_operations billie_credit_reservations billie_credit_grants billie_credit_reward_claims
      billie_credit_audit_events billie_credit_wallets billie_credit_policy_versions community_honors]
    tables.each { |table| ActiveRecord::Base.connection.execute("DELETE FROM #{table}") }
    User.where(id: Array(@users).map(&:id)).destroy_all
  end

  BARRIER_TIMEOUT = 15 # seconds; every racer must hold its own connection before the start signal
  RACE_TIMEOUT = 60

  class RaceSetupError < StandardError; end

  # Runs `count` threads that each check out their own connection, wait for each other, then run the
  # block. The main thread gives back its connection first, and `count` must fit in the pool: a racer that
  # cannot get a connection would otherwise leave the others waiting on the barrier forever.
  def race(count = 2)
    pool = ActiveRecord::Base.connection_pool
    pool.release_connection
    raise RaceSetupError, "race(#{count}) needs #{count} connections; the test pool has #{pool.size}" if count > pool.size
    barrier = Concurrent::CyclicBarrier.new(count)
    threads = Array.new(count) do |index|
      Thread.new do
        Thread.current.report_on_exception = false
        pool.with_connection do
          raise RaceSetupError, "racer #{index}: barrier not reached within #{BARRIER_TIMEOUT}s" unless barrier.wait(BARRIER_TIMEOUT)
          begin
            yield index
          rescue => error
            error
          end
        end
      end
    end
    threads.map do |thread|
      raise RaceSetupError, "racer did not finish within #{RACE_TIMEOUT}s" unless thread.join(RACE_TIMEOUT)
      thread.value # re-raises a setup failure (no connection, barrier timeout) in the test itself
    end
  ensure
    threads&.each { |thread| thread.kill if thread.alive? }
  end

  test "two racing reservations cannot overspend one wallet" do
    user = create(:onboarded_user)
    @users = [user]
    BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 100, idempotency_key: "g")
    results = race { |i| BillieCredits::Accounting.reserve!(user: user, units: 60, feature: "insight.generate", idempotency_key: "r#{i}") }
    assert_equal 1, results.count { |r| r.is_a?(Hash) }
    assert_equal 1, results.count { |r| r.is_a?(BillieCredits::Errors::InsufficientCredits) }
    assert_equal [40, 60], balance(user).values_at(:available, :reserved)
    assert BillieCredits::Reconciliation.check(BillieCredits::Wallet.find_by!(user: user))[:ok]
  end

  test "the same idempotency key raced twice posts once" do
    user = create(:onboarded_user)
    @users = [user]
    results = race { BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 25, idempotency_key: "same") }
    assert_equal [false, true], results.map { |r| r["replayed"] }.sort_by { |v| v ? 1 : 0 }
    assert_equal 25, balance(user)[:available]
  end

  test "two reviewers issuing one claim at once create exactly one grant" do
    member = founding_member!
    developer = create(:onboarded_user)
    @users = [member, developer]
    with_credit_env("BILLIE_ADMIN_OWNER_IDS" => developer.finance_owner_uid) do
      claim = BillieCredits::RewardClaims.submit!(user: member, contribution_ref: "c:1", activities: %w[basic_feedback], policy_version: BillieCredits::RewardPolicy.version)
      BillieCredits::RewardClaims.validate!(claim: claim, reviewer: developer)
      results = race { BillieCredits::RewardClaims.issue!(claim: claim, actor: developer) }
      assert results.all? { |r| r.is_a?(BillieCredits::RewardClaim) }, results.inspect
    end
    assert_equal 1, BillieCredits::Grant.where(source: "contribution").count
    assert_equal 10, balance(member)[:available]
  end

  # --- WS09: reservations, settlement and maintenance under contention -------------------------------

  def wallet_of(user) = BillieCredits::Wallet.find_by!(user: user)

  def assert_reconciled(user)
    result = BillieCredits::Reconciliation.check(wallet_of(user))
    assert result[:ok], result.inspect
  end

  # Five racers (the test pool is 5 connections) for 50 units across two grants, 15 each: 3 fit, 2 must lose.
  test "parallel reservations against one balance never oversell it" do
    user = create(:onboarded_user)
    @users = [user]
    BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 30, idempotency_key: "g1")
    BillieCredits::Accounting.grant!(user: user, source: "referral", units: 20, idempotency_key: "g2")
    results = race(5) { |i| BillieCredits::Accounting.reserve!(user: user, units: 15, feature: "insight.generate", idempotency_key: "r#{i}") }
    won = results.count { |r| r.is_a?(Hash) }
    assert_equal 3, won, results.inspect
    assert_equal 2, results.count { |r| r.is_a?(BillieCredits::Errors::InsufficientCredits) }, results.inspect
    assert_equal [5, 45, 0], balance(user).values_at(:available, :reserved, :consumed)
    assert_equal 45, BillieCredits::Reservation.held.sum(:units)
    assert BillieCredits::Grant.all.all? { |grant| grant.available_units >= 0 }
    assert_reconciled(user)
  end

  test "settle, release and the reaper racing for one hold: exactly one closes it" do
    user = create(:onboarded_user)
    @users = [user]
    BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 10, idempotency_key: "g")
    hold = BillieCredits::Accounting.reserve!(user: user, units: 10, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 60)
    id = hold["reservation_id"]
    # The reaper sees the hold as overdue (its own clock); settle and release act before the deadline.
    results = race(3) do |i|
      case i
      when 0 then BillieCredits::Accounting.settle!(user: user, reservation_id: id, units: 6, idempotency_key: "s")
      when 1 then BillieCredits::Accounting.release!(user: user, reservation_id: id, idempotency_key: "rel")
      else BillieCredits::Accounting.sweep_reservations!(now: 5.minutes.from_now)
      end
    end
    settled, released, reaper = results
    closers = [settled.is_a?(Hash), released.is_a?(Hash), reaper.is_a?(Hash) && reaper[:expired] == 1]
    assert_equal 1, closers.count(true), results.inspect
    assert_kind_of BillieCredits::Errors::ReservationClosed, settled unless settled.is_a?(Hash)
    assert_kind_of BillieCredits::Errors::ReservationClosed, released unless released.is_a?(Hash)
    assert_equal({expired: 0, failed: 0}, reaper.slice(:expired, :failed)) unless closers[2]
    reservation = BillieCredits::Reservation.find_by!(public_id: id)
    expected = if closers[0] then ["settled", 4, 6]
    elsif closers[1] then ["released", 10, 0]
    else ["expired", 10, 0]
    end
    assert_equal expected, [reservation.status, balance(user)[:available], balance(user)[:consumed]]
    assert_equal 0, balance(user)[:reserved]
    assert_equal 1, BillieCredits::Entry.where(reservation_id: reservation.id, kind: %w[settle release]).pluck(:operation_id).uniq.size
    assert_reconciled(user)
  end

  test "revoking a grant while reservations race for it leaves no unit stranded or oversold" do
    user = create(:onboarded_user)
    @users = [user]
    grant = BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 40, idempotency_key: "g")
    results = race(5) do |i|
      next BillieCredits::Accounting.revoke_grant!(user: user, grant_id: grant["grant_id"], idempotency_key: "rv") if i.zero?
      BillieCredits::Accounting.reserve!(user: user, units: 10, feature: "insight.generate", idempotency_key: "r#{i}")
    end
    assert_kind_of Hash, results.first, results.inspect
    holds = results.drop(1).select { |r| r.is_a?(Hash) }
    assert results.drop(1).all? { |r| r.is_a?(Hash) || r.is_a?(BillieCredits::Errors::InsufficientCredits) }, results.inspect
    row = BillieCredits::Grant.find_by!(public_id: grant["grant_id"])
    assert_equal "revoked", row.status
    assert_equal [0, holds.size * 10, 40 - holds.size * 10], [row.available_units, row.reserved_units, row.revoked_units]
    assert_equal row.revoked_units, results.first["revoked_units"]
    # Holds taken before the revocation settle or release; nothing they return becomes available again.
    holds.each_with_index do |hold, index|
      if index.even?
        BillieCredits::Accounting.settle!(user: user, reservation_id: hold["reservation_id"], units: 4, idempotency_key: "s#{index}")
      else
        BillieCredits::Accounting.release!(user: user, reservation_id: hold["reservation_id"], idempotency_key: "rel#{index}")
      end
    end
    row.reload
    assert_equal [0, 0], [row.available_units, row.reserved_units]
    assert_equal 40, row.consumed_units + row.revoked_units
    assert_equal 0, balance(user)[:available]
    assert_reconciled(user)
  end

  test "the same reserve and settle keys raced four times post one operation each" do
    user = create(:onboarded_user)
    @users = [user]
    BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 50, idempotency_key: "g")
    reserves = race(4) { BillieCredits::Accounting.reserve!(user: user, units: 20, feature: "insight.generate", idempotency_key: "reserve:req-1") }
    assert reserves.all? { |r| r.is_a?(Hash) }, reserves.inspect
    assert_equal 1, reserves.map { |r| r["reservation_id"] }.uniq.size
    assert_equal 1, reserves.count { |r| !r["replayed"] }
    id = reserves.first["reservation_id"]
    settles = race(4) { BillieCredits::Accounting.settle!(user: user, reservation_id: id, units: 20, idempotency_key: "settle:req-1") }
    assert settles.all? { |r| r.is_a?(Hash) }, settles.inspect
    assert_equal 1, settles.count { |r| !r["replayed"] }
    assert_equal [30, 0, 20], balance(user).values_at(:available, :reserved, :consumed)
    assert_equal({"grant" => 1, "reserve" => 1, "settle" => 1}, BillieCredits::Operation.group(:kind).count)
    assert_reconciled(user)
  end

  test "two maintenance runs at once expire each overdue hold once" do
    user = create(:onboarded_user)
    @users = [user]
    BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 30, idempotency_key: "g")
    6.times { |i| BillieCredits::Accounting.reserve!(user: user, units: 5, feature: "insight.generate", idempotency_key: "r#{i}", ttl_seconds: 60) }
    results = race(2) { BillieCredits::Maintenance.call(now: 10.minutes.from_now) }
    assert results.all? { |r| r.is_a?(Hash) }, results.inspect
    assert_equal 6, results.sum { |r| r[:holds][:expired] }
    assert_equal [0, 0], results.map { |r| r[:holds][:failed] }
    assert_equal 6, BillieCredits::Entry.where(kind: "release").count
    assert_equal [30, 0], balance(user).values_at(:available, :reserved)
    assert_reconciled(user)
  end
end
