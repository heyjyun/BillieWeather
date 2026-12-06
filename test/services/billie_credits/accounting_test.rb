require "test_helper"
require "support/billie_credits_helpers"

class BillieCredits::AccountingTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  A = BillieCredits::Accounting
  E = BillieCredits::Errors

  setup do
    BillieCredits::PolicyStore.reset!
    @user = create(:onboarded_user)
  end

  test "grant, reserve, settle partially and release the remainder, reconciled against the ledger" do
    A.grant!(user: @user, source: "promotional", units: 100, idempotency_key: "g1")
    hold = A.reserve!(user: @user, units: 50, feature: "ask_billie.answer", idempotency_key: "r1")
    assert_equal [50, 50], balance(@user).values_at(:available, :reserved)
    settled = A.settle!(user: @user, reservation_id: hold["reservation_id"], units: 20, idempotency_key: "s1")
    assert_equal [20, 30], settled.values_at("settled_units", "released_units")
    assert_equal [80, 0, 20], balance(@user).values_at(:available, :reserved, :consumed)
    assert BillieCredits::Reconciliation.check(BillieCredits::Wallet.find_by!(user: @user))[:ok]
  end

  test "an exact replay returns the stored result and a different request under the key conflicts" do
    first = A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "same")
    again = A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "same")
    assert_equal first["grant_id"], again["grant_id"]
    assert again["replayed"]
    assert_equal 10, balance(@user)[:available]
    assert_raises(E::Conflict) { A.grant!(user: @user, source: "promotional", units: 11, idempotency_key: "same") }
    hold = A.reserve!(user: @user, units: 4, feature: "insight.generate", idempotency_key: "hold")
    2.times { A.settle!(user: @user, reservation_id: hold["reservation_id"], units: 4, idempotency_key: "settle") }
    assert_equal 4, balance(@user)[:consumed]
    assert_raises(E::ReservationClosed) { A.settle!(user: @user, reservation_id: hold["reservation_id"], units: 4, idempotency_key: "settle-2") }
  end

  test "refuses overspending, fractional units and sources that cannot be issued directly" do
    A.grant!(user: @user, source: "compensation", units: 5, idempotency_key: "g")
    assert_raises(E::InsufficientCredits) { A.reserve!(user: @user, units: 6, feature: "insight.generate", idempotency_key: "r") }
    assert_raises(E::Invalid) { A.reserve!(user: @user, units: 1.5, feature: "insight.generate", idempotency_key: "r2") }
    assert_raises(E::Invalid) { A.grant!(user: @user, source: "promotional", units: "2.5", idempotency_key: "g2") }
    assert_raises(E::Forbidden) { A.grant!(user: @user, source: "contribution", units: 5, idempotency_key: "c") }
    assert_raises(E::Forbidden) { A.grant!(user: @user, source: "purchased", units: 5, idempotency_key: "p") }
    assert_raises(E::Disabled) { BillieCredits::Purchases.fulfill!(user: @user, provider: "x", payment_ref: "1", units: 5) }
    assert_raises(ActiveRecord::StatementInvalid) do
      BillieCredits::Grant.create!(wallet: BillieCredits::Wallet.for!(@user), source: "contribution", units: 5, available_units: 5)
    end
  end

  test "feedback, reports and corrections never consume credits" do
    A.grant!(user: @user, source: "promotional", units: 50, idempotency_key: "g")
    %w[feedback_submission report_issue answer_and_earn correction system_learning].each do |feature|
      assert_raises(E::Forbidden) { A.reserve!(user: @user, units: 1, feature: feature, idempotency_key: "r-#{feature}") }
      assert_equal 0, BillieCredits::Pricing.estimate(feature: feature)[:units]
    end
    assert_equal 0, BillieCredits::Pricing.estimate(feature: "ask_billie.answer")[:units], "no price is active"
    assert_equal 50, balance(@user)[:available]
  end

  test "multi-grant holds follow source priority, failed tasks are released and charges can be reversed once" do
    A.grant!(user: @user, source: "referral", units: 30, idempotency_key: "ref")
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "promo")
    hold = A.reserve!(user: @user, units: 40, feature: "insight.generate", idempotency_key: "r")
    lines = BillieCredits::Entry.where(kind: "reserve").order(:line).map { |entry| [entry.grant.source, entry.units] }
    assert_equal [["promotional", 20], ["referral", 20]], lines
    A.release!(user: @user, reservation_id: hold["reservation_id"], idempotency_key: "rel")
    assert_equal 50, balance(@user)[:available]
    hold = A.reserve!(user: @user, units: 25, feature: "insight.generate", idempotency_key: "r2")
    A.settle!(user: @user, reservation_id: hold["reservation_id"], units: 25, idempotency_key: "s2")
    A.reverse_charge!(user: @user, reservation_id: hold["reservation_id"], idempotency_key: "rev")
    assert_equal [50, 0], balance(@user).values_at(:available, :consumed)
    assert_raises(E::ReservationClosed) { A.reverse_charge!(user: @user, reservation_id: hold["reservation_id"], idempotency_key: "rev-2") }
    assert BillieCredits::Reconciliation.check(BillieCredits::Wallet.find_by!(user: @user))[:ok]
  end

  test "expired holds cannot be settled and the reaper releases each exactly once" do
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    hold = A.reserve!(user: @user, units: 10, feature: "insight.generate", idempotency_key: "r", ttl_seconds: 60)
    travel 2.minutes do
      assert_raises(E::ReservationExpired) { A.settle!(user: @user, reservation_id: hold["reservation_id"], units: 5, idempotency_key: "s") }
      assert_equal 1, A.expire_reservations!
      assert_equal 0, A.expire_reservations!
    end
    assert_equal [10, 0, 0], balance(@user).values_at(:available, :reserved, :consumed)
    assert_equal "expired", BillieCredits::Reservation.find_by!(public_id: hold["reservation_id"]).status
  end

  test "expiry stays inert while the ledger policy disables it" do
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g", expires_at: 1.day.from_now)
    assert_nil BillieCredits::Grant.last.expires_at
    travel 3.days { assert_equal 0, A.expire_grants! }
    assert_equal 10, balance(@user)[:available]
  end

  test "reconciliation reports a projection that drifted from the ledger" do
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    grant = BillieCredits::Grant.last
    grant.update_columns(available_units: 9, revoked_units: 1)
    result = BillieCredits::Reconciliation.check(grant.wallet)
    refute result[:ok]
    assert_includes result[:mismatches].map { |m| m[:field] }, "available_units"
  end

  test "ledger lines are immutable and adjustments are developer-only" do
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    entry = BillieCredits::Entry.last
    assert_raises(ActiveRecord::ReadOnlyRecord) { entry.update!(units: 99) }
    assert_raises(ActiveRecord::ReadOnlyRecord) { entry.destroy }
    assert_raises(E::Forbidden) { A.adjust!(user: @user, units: 5, actor: create(:onboarded_user), reason: "x", idempotency_key: "a") }
    developer = create(:onboarded_user)
    with_credit_env("BILLIE_ADMIN_OWNER_IDS" => developer.finance_owner_uid) do
      A.adjust!(user: @user, units: 5, actor: developer, reason: "goodwill", idempotency_key: "a1")
      A.adjust!(user: @user, units: -12, actor: developer, reason: "correction", idempotency_key: "a2")
    end
    assert_equal 3, balance(@user)[:available]
  end
end
