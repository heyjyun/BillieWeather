require "test_helper"
require "support/billie_credits_helpers"

# VL2-D adversarial checks for 48032c45 / 336c0e21 / 4f7195b9 (Billie Credits ledger, maintenance, metering).
# Synthetic users only; the "task" is a Ruby block. Place under test/services/billie_credits/ in an export.
class BillieCredits::VL2DAdversarialTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  A = BillieCredits::Accounting
  M = BillieCredits::Metering
  E = BillieCredits::Errors

  setup do
    BillieCredits::PolicyStore.reset!
    @user = create(:onboarded_user)
  end

  teardown { BillieCredits::PolicyStore.reset! }

  def wallet = BillieCredits::Wallet.find_by!(user: @user)

  def developer = (@developer ||= create(:onboarded_user))

  def pricing!(tariffs)
    with_credit_env("BILLIE_ADMIN_OWNER_IDS" => developer.finance_owner_uid) do
      settings = BillieCredits::PolicyStore.settings("pricing").as_json
      settings["active"] = true
      tariffs.each { |feature, units| settings["features"][feature] = {"tier" => "standard", "units" => units} }
      BillieCredits::PolicyStore.save!(kind: "pricing", settings: settings, actor: developer, note: "vl2d")
    end
  end

  def enable_expiry!(days = 30)
    with_credit_env("BILLIE_ADMIN_OWNER_IDS" => developer.finance_owner_uid) do
      settings = BillieCredits::PolicyStore.settings("ledger").as_json
      settings["expiry"] = {"enabled" => true, "days_by_source" => settings.dig("expiry", "days_by_source").transform_values { days }}
      BillieCredits::PolicyStore.save!(kind: "ledger", settings: settings, actor: developer, note: "vl2d expiry")
    end
  end

  def assert_sound
    result = BillieCredits::Reconciliation.check(wallet)
    assert result[:ok], result.inspect
    BillieCredits::Grant.where(wallet: wallet).where.not(status: "active").each { |g| assert_equal 0, g.available_units }
  end

  test "grant revoked while a metered task runs: the task still settles once, the rest is revoked, nothing stranded" do
    pricing!("ask_billie.answer" => 7)
    g = A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "k1") do |hold|
      A.revoke_grant!(user: @user, grant_id: g["grant_id"], idempotency_key: "rv")
      hold.charge = 3
      :ok
    end
    assert_equal ["settled", 3], [outcome.status, outcome.charged_units]
    assert_equal [0, 0, 3], balance(@user).values_at(:available, :reserved, :consumed)
    # The retry must not charge again nor reopen anything.
    again = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "k1") { |h| h.settled? ? :stored : :fresh }
    assert_equal [:stored, 3], [again.value, again.charged_units]
    assert_equal 1, BillieCredits::Entry.where(kind: "settle").count
    assert_sound
  end

  test "charge reversed after the grant expired is forfeited, not spendable; a second reversal is refused" do
    enable_expiry!(30)
    pricing!("ask_billie.answer" => 5)
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    out = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "k1") { :ok }
    travel_to 40.days.from_now
    assert_equal 1, A.expire_grants!
    result = A.reverse_charge!(user: @user, reservation_id: out.reservation_id, idempotency_key: "rc1", actor: developer, reason: "x")
    assert_equal [5, 5], result.values_at("reversed_units", "forfeited_units")
    assert_raises(E::ReservationClosed) { A.reverse_charge!(user: @user, reservation_id: out.reservation_id, idempotency_key: "rc2", actor: developer, reason: "x") }
    assert_equal 0, balance(@user)[:available]
    assert_sound
  end

  test "an attempt whose hold expired cannot be charged later, and the retry is charged exactly once" do
    pricing!("ask_billie.answer" => 7)
    A.grant!(user: @user, source: "promotional", units: 30, idempotency_key: "g")
    # Attempt 1 reserved and is still "running" when its hold expires.
    first = A.reserve!(user: @user, units: 7, feature: "ask_billie.answer", idempotency_key: "reserve:k1", ttl_seconds: 60,
      pricing_version: BillieCredits::Policy.pricing_version)
    travel_to 5.minutes.from_now
    pricing!("ask_billie.answer" => 11) # the tariff also changed
    retry_outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "k1", ttl_seconds: 600) { :ok }
    assert_equal ["settled", 11], [retry_outcome.status, retry_outcome.charged_units]
    # The original attempt now finishes and tries to settle with the original key.
    assert_raises(E::ReservationClosed) { A.settle!(user: @user, reservation_id: first["reservation_id"], units: 7, idempotency_key: "settle:k1") }
    # A third call is a replay of the settled second attempt.
    third = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "k1") { |h| h.settled? ? :stored : :fresh }
    assert_equal [:stored, 11], [third.value, third.charged_units]
    assert_equal [19, 0, 11], balance(@user).values_at(:available, :reserved, :consumed)
    assert_sound
  end

  test "wallet frozen while a metered task runs: no charge, no stranded hold after the reaper, retry does not double-charge" do
    pricing!("ask_billie.answer" => 7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    raised = nil
    begin
      M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "k1", ttl_seconds: 60) do
        wallet.update!(status: "frozen")
        :ok
      end
    rescue => error
      raised = error
    end
    assert_equal 0, balance(@user)[:consumed], "frozen wallet must not be charged (raised #{raised.class})"
    travel_to 5.minutes.from_now
    BillieCredits::Maintenance.call
    assert_equal 0, BillieCredits::Reservation.held.count
    wallet.update!(status: "active")
    out = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "k1") { :ok }
    assert_equal ["settled", 7], [out.status, out.charged_units]
    assert_equal [13, 0, 7], balance(@user).values_at(:available, :reserved, :consumed)
    assert_sound
  end

  # OBSERVATION probe (not asserted as a defect): a request key reused for a DIFFERENT feature reuses the
  # first feature's settled hold, so the second (pricier) feature is reported settled at the first tariff.
  test "probe: same request key, different feature" do
    pricing!("ask_billie.answer" => 2, "insight.generate" => 9)
    A.grant!(user: @user, source: "promotional", units: 50, idempotency_key: "g")
    M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "shared") { :cheap }
    second = M.with_hold(user: @user, feature: "insight.generate", request_key: "shared") { |h| h.settled? ? :stored : :expensive_work }
    puts "VL2D-PROBE same-key/different-feature => value=#{second.value} status=#{second.status} charged=#{second.charged_units} consumed=#{balance(@user)[:consumed]}"
    assert_equal 2, balance(@user)[:consumed]
  end

  test "maintenance run twice in a row changes nothing the second time" do
    enable_expiry!(1)
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g1")
    A.grant!(user: @user, source: "purchased", units: 10, idempotency_key: "g2")
    A.reserve!(user: @user, units: 15, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 60)
    travel_to 3.days.from_now
    first = BillieCredits::Maintenance.call
    entries = BillieCredits::Entry.count
    ops = BillieCredits::Operation.count
    second = BillieCredits::Maintenance.call
    assert_equal "ok", first[:status], first.inspect
    assert_equal "ok", second[:status], second.inspect
    assert_equal [entries, ops], [BillieCredits::Entry.count, BillieCredits::Operation.count]
    assert_equal 0, balance(@user)[:available]
    assert_sound
  end
end
