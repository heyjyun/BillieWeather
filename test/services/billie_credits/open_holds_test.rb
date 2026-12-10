require "test_helper"
require "support/billie_credits_helpers"

# Revocation, expiry and refunds while a reservation is open (WS09, nightly review "Credits"): units that come
# back to a closed grant must never become available again, and nothing may be left where no operation can
# reach it. Synthetic users only.
class BillieCredits::OpenHoldsTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  A = BillieCredits::Accounting
  E = BillieCredits::Errors

  setup do
    BillieCredits::PolicyStore.reset!
    @user = create(:onboarded_user)
  end

  teardown { BillieCredits::PolicyStore.reset! }

  def wallet = BillieCredits::Wallet.find_by!(user: @user)

  def grant_row(result) = BillieCredits::Grant.find_by!(public_id: result["grant_id"])

  def buckets(grant) = grant.reload.attributes.slice("available_units", "reserved_units", "consumed_units", "revoked_units", "expired_units").values

  def enable_expiry!(days = 30)
    developer = create(:onboarded_user)
    with_credit_env("BILLIE_ADMIN_OWNER_IDS" => developer.finance_owner_uid) do
      settings = BillieCredits::PolicyStore.settings("ledger").as_json
      settings["expiry"] = {"enabled" => true, "days_by_source" => settings.dig("expiry", "days_by_source").transform_values { days }}
      BillieCredits::PolicyStore.save!(kind: "ledger", settings: settings, actor: developer, note: "test expiry")
    end
  end

  def assert_sound
    result = BillieCredits::Reconciliation.check(wallet)
    assert result[:ok], result.inspect
    BillieCredits::Grant.where(wallet: wallet).where.not(status: "active").each do |grant|
      assert_equal 0, grant.available_units, "closed grant #{grant.status} still has available units"
    end
  end

  test "releasing a hold after its grant was revoked revokes the returned units instead of stranding them" do
    grant = grant_row(A.grant!(user: @user, source: "promotional", units: 100, idempotency_key: "g"))
    hold = A.reserve!(user: @user, units: 40, feature: "insight.generate", idempotency_key: "r")
    assert_equal 60, A.revoke_grant!(user: @user, grant_id: grant.public_id, idempotency_key: "rv")["revoked_units"]
    assert_equal [0, 40, 0, 60, 0], buckets(grant)
    A.release!(user: @user, reservation_id: hold["reservation_id"], idempotency_key: "rel")
    assert_equal [0, 0, 0, 100, 0], buckets(grant)
    assert_equal "revoked", grant.status
    assert_equal 0, balance(@user)[:available]
    assert_sound
  end

  test "a hold taken before revocation may still settle; the unused remainder is revoked" do
    grant = grant_row(A.grant!(user: @user, source: "promotional", units: 100, idempotency_key: "g"))
    hold = A.reserve!(user: @user, units: 40, feature: "insight.generate", idempotency_key: "r")
    A.revoke_grant!(user: @user, grant_id: grant.public_id, idempotency_key: "rv")
    A.settle!(user: @user, reservation_id: hold["reservation_id"], units: 15, idempotency_key: "s")
    assert_equal [0, 0, 15, 85, 0], buckets(grant)
    assert_sound
  end

  test "the hold reaper returns nothing to a revoked grant" do
    grant = grant_row(A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g"))
    A.reserve!(user: @user, units: 10, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 60)
    A.revoke_grant!(user: @user, grant_id: grant.public_id, idempotency_key: "rv")
    travel(2.minutes) { assert_equal 1, A.expire_reservations! }
    assert_equal [0, 0, 0, 10, 0], buckets(grant)
    assert_sound
  end

  test "a charge reversed after the grant was revoked is revoked, not made available" do
    grant = grant_row(A.grant!(user: @user, source: "promotional", units: 50, idempotency_key: "g"))
    hold = A.reserve!(user: @user, units: 20, feature: "insight.generate", idempotency_key: "r")
    A.settle!(user: @user, reservation_id: hold["reservation_id"], units: 20, idempotency_key: "s")
    A.revoke_grant!(user: @user, grant_id: grant.public_id, idempotency_key: "rv")
    result = A.reverse_charge!(user: @user, reservation_id: hold["reservation_id"], idempotency_key: "rc")
    assert_equal 20, result["reversed_units"]
    assert_equal 20, result["forfeited_units"]
    assert_equal [0, 0, 0, 50, 0], buckets(grant)
    assert_sound
  end

  test "a partial revocation leaves the grant open and released units available" do
    grant = grant_row(A.grant!(user: @user, source: "promotional", units: 100, idempotency_key: "g"))
    hold = A.reserve!(user: @user, units: 40, feature: "insight.generate", idempotency_key: "r")
    assert_equal 30, A.revoke_grant!(user: @user, grant_id: grant.public_id, units: 30, idempotency_key: "rv")["revoked_units"]
    A.release!(user: @user, reservation_id: hold["reservation_id"], idempotency_key: "rel")
    assert_equal [70, 0, 0, 30, 0], buckets(grant)
    assert_equal "active", grant.status
    assert_sound
  end

  test "grant expiry closes a grant with an open hold and the released units expire with it" do
    enable_expiry!(30)
    grant = grant_row(A.grant!(user: @user, source: "promotional", units: 100, idempotency_key: "g"))
    assert grant.expires_at
    start = Time.current
    travel_to start + 29.days
    hold = A.reserve!(user: @user, units: 40, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 86_400)
    travel_to start + 31.days
    assert_equal 1, A.expire_grants!
    assert_equal [0, 40, 0, 0, 60], buckets(grant)
    assert_equal "expired", grant.status
    assert_equal 0, A.expire_grants!, "an expired grant is not visited again"
    A.release!(user: @user, reservation_id: hold["reservation_id"], idempotency_key: "rel")
    assert_equal [0, 0, 0, 0, 100], buckets(grant)
    assert_sound
  end

  test "units released to a grant that passed its expiry before the expiry run are expired at once" do
    enable_expiry!(30)
    grant = grant_row(A.grant!(user: @user, source: "promotional", units: 100, idempotency_key: "g"))
    start = Time.current
    travel_to start + 29.days
    hold = A.reserve!(user: @user, units: 100, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 86_400)
    travel_to start + 31.days
    assert_equal 1, A.expire_reservations!
    assert_equal [0, 0, 0, 0, 100], buckets(grant)
    assert_equal 0, balance(@user)[:available]
    assert_equal "expired", BillieCredits::Reservation.find_by!(public_id: hold["reservation_id"]).status
    A.expire_grants!
    assert_equal "expired", grant.reload.status
    assert_sound
  end

  test "a grant retried later under the same key is a replay while expiry is enabled, not a conflict" do
    enable_expiry!(30)
    first = A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    travel_to 5.seconds.from_now
    again = A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    assert again["replayed"]
    assert_equal first["grant_id"], again["grant_id"]
    assert_equal 10, balance(@user)[:available]
    assert_raises(E::Conflict) { A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g", expires_at: 3.days.from_now) }
  end

  test "the reaper and grant expiry still run for a frozen wallet, and one failing hold does not stop the others" do
    other = create(:onboarded_user)
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    A.grant!(user: other, source: "promotional", units: 10, idempotency_key: "g")
    A.reserve!(user: @user, units: 10, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 60)
    A.reserve!(user: other, units: 10, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 60)
    wallet.update!(status: "frozen")
    assert_raises(E::Forbidden) { A.reserve!(user: @user, units: 1, feature: "insight.generate", idempotency_key: "r2") }
    travel 2.minutes do
      assert_equal 2, A.expire_reservations!
    end
    assert_equal 0, BillieCredits::Reservation.held.count
    assert_equal [10, 0], balance(other).values_at(:available, :reserved)
    assert_equal 0, balance(@user)[:reserved]
  end

  test "the reaper works through more holds than one batch and reports what it did" do
    A.grant!(user: @user, source: "promotional", units: 50, idempotency_key: "g")
    5.times { |i| A.reserve!(user: @user, units: 2, feature: "insight.generate", idempotency_key: "r#{i}", ttl_seconds: 60) }
    travel 2.minutes do
      report = A.sweep_reservations!(batch: 2)
      assert_equal({expired: 5, failed: 0, remaining: 0}, report.slice(:expired, :failed, :remaining))
    end
    assert_equal [50, 0], balance(@user).values_at(:available, :reserved)
    assert_sound
  end
end
