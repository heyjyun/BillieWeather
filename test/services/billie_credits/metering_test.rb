require "test_helper"
require "support/billie_credits_helpers"

# BillieCredits::Metering.with_hold: reserve → settle/release exactly once per request key. The "task" in
# these tests is a plain Ruby block (no AI provider is called, real or mocked).
class BillieCredits::MeteringTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  A = BillieCredits::Accounting
  M = BillieCredits::Metering
  E = BillieCredits::Errors

  setup do
    BillieCredits::PolicyStore.reset!
    @user = create(:onboarded_user)
  end

  teardown { BillieCredits::PolicyStore.reset! }

  def activate_pricing!(units = 7)
    developer = create(:onboarded_user)
    with_credit_env("BILLIE_ADMIN_OWNER_IDS" => developer.finance_owner_uid) do
      settings = BillieCredits::PolicyStore.settings("pricing").as_json
      settings["active"] = true
      settings["features"]["ask_billie.answer"] = {"tier" => "standard", "units" => units}
      BillieCredits::PolicyStore.save!(kind: "pricing", settings: settings, actor: developer, note: "test tariff")
    end
  end

  def wallet = BillieCredits::Wallet.find_by(user: @user)

  test "while pricing is inactive the task runs and nothing is written" do
    outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") do |hold|
      refute hold.chargeable?
      :answer
    end
    assert_equal [:answer, "not_chargeable", 0], [outcome.value, outcome.status, outcome.charged_units]
    assert_nil wallet
    assert_equal 0, BillieCredits::Operation.count
  end

  test "while the feature flag is off the task runs and nothing is written" do
    activate_pricing!
    BillieCredits::Feature.stub(:enabled?, false) do
      outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") { :answer }
      assert_equal "not_chargeable", outcome.status
    end
    assert_equal 0, BillieCredits::Entry.count
  end

  test "a successful task is charged once, and a retry under the same key is not charged again" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    runs = 0
    task = lambda do |hold|
      next :stored if hold.settled?
      runs += 1
      :fresh
    end
    first = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1", &task)
    assert_equal [:fresh, "settled", 7, false], [first.value, first.status, first.charged_units, first.replayed]
    again = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1", &task)
    assert_equal [:stored, "settled", 7, true], [again.value, again.status, again.charged_units, again.replayed]
    assert_equal first.reservation_id, again.reservation_id
    assert_equal 1, runs
    assert_equal [13, 0, 7], balance(@user).values_at(:available, :reserved, :consumed)
    assert_equal 1, BillieCredits::Entry.where(kind: "settle").count
    assert BillieCredits::Reconciliation.check(wallet)[:ok]
  end

  test "a failed task is released and not charged; the retry gets a new hold and is charged once" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    assert_raises(Timeout::Error) { M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") { raise Timeout::Error } }
    assert_equal [20, 0, 0], balance(@user).values_at(:available, :reserved, :consumed)
    assert_equal %w[released], BillieCredits::Reservation.pluck(:status)
    outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") { :ok }
    assert_equal ["settled", 7], [outcome.status, outcome.charged_units]
    assert_equal [13, 0, 7], balance(@user).values_at(:available, :reserved, :consumed)
    assert BillieCredits::Reconciliation.check(wallet)[:ok]
  end

  test "an attempt that died while holding is resumed by the retry and charged once" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    # The first attempt's process was killed after the reserve: its hold is still open.
    A.reserve!(user: @user, units: 7, feature: "ask_billie.answer", idempotency_key: "reserve:req-1", pricing_version: BillieCredits::Policy.pricing_version)
    outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") do |hold|
      assert hold.replayed?
      refute hold.settled?
      :ok
    end
    assert_equal ["settled", 7], [outcome.status, outcome.charged_units]
    assert_equal 1, BillieCredits::Reservation.count
    assert_equal [13, 0, 7], balance(@user).values_at(:available, :reserved, :consumed)
  end

  test "a retry that finds the earlier attempt's hold already past its expiry closes it and works under a new hold" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    stale = A.reserve!(user: @user, units: 7, feature: "ask_billie.answer", idempotency_key: "reserve:req-1", ttl_seconds: 60,
      pricing_version: BillieCredits::Policy.pricing_version)
    travel_to 5.minutes.from_now # the first attempt died; the reaper has not run yet
    outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1", ttl_seconds: 60) do |hold|
      refute hold.replayed?, "the retry must not work on a hold that can no longer be settled"
      :ok
    end
    assert_equal ["settled", 7], [outcome.status, outcome.charged_units]
    refute_equal stale["reservation_id"], outcome.reservation_id
    assert_equal "released", BillieCredits::Reservation.find_by!(public_id: stale["reservation_id"]).status
    assert_equal [13, 0, 7], balance(@user).values_at(:available, :reserved, :consumed)
    assert BillieCredits::Reconciliation.check(wallet)[:ok]
  end

  test "a failing retry does not release the hold of an earlier attempt that may still be running" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    first = A.reserve!(user: @user, units: 7, feature: "ask_billie.answer", idempotency_key: "reserve:req-1",
      pricing_version: BillieCredits::Policy.pricing_version)
    assert_raises(Timeout::Error) { M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") { raise Timeout::Error } }
    assert_equal "held", BillieCredits::Reservation.find_by!(public_id: first["reservation_id"]).status
    # The earlier attempt finishes and is charged once.
    A.settle!(user: @user, reservation_id: first["reservation_id"], units: 7, idempotency_key: "settle:req-1")
    assert_equal [13, 0, 7], balance(@user).values_at(:available, :reserved, :consumed)
  end

  test "a task that finished charging 0 units is not repeated or charged by a retry" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    runs = 0
    task = lambda do |hold|
      next :stored if hold.settled?
      runs += 1
      hold.charge = 0
      :fresh
    end
    M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1", &task)
    again = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1", &task)
    assert_equal [:stored, 0], [again.value, again.charged_units]
    assert_equal 1, runs
    assert_equal 1, BillieCredits::Reservation.count
    assert_equal [20, 0, 0], balance(@user).values_at(:available, :reserved, :consumed)
  end

  test "a retry after the tariff changed finds the earlier attempt instead of a conflict" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    first = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") { :fresh }
    activate_pricing!(9)
    again = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") { |hold| hold.settled? ? :stored : :fresh }
    assert_equal [:stored, "settled", 7, first.reservation_id], [again.value, again.status, again.charged_units, again.reservation_id]
    assert_equal [13, 0, 7], balance(@user).values_at(:available, :reserved, :consumed)
  end

  test "a task that outlives its hold is not charged and the hold is closed" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 20, idempotency_key: "g")
    outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1", ttl_seconds: 60) do
      travel_to 5.minutes.from_now
      :late
    end
    assert_equal [:late, "expired", 0], [outcome.value, outcome.status, outcome.charged_units]
    assert_equal [20, 0, 0], balance(@user).values_at(:available, :reserved, :consumed)
    assert_equal 0, BillieCredits::Reservation.held.count
  end

  test "the task may charge less than was held, never more; insufficient credits stop it before it runs" do
    activate_pricing!(7)
    A.grant!(user: @user, source: "promotional", units: 10, idempotency_key: "g")
    outcome = M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-1") do |hold|
      assert_raises(E::Invalid) { hold.charge = 8 }
      hold.charge = 3
    end
    assert_equal 3, outcome.charged_units
    assert_equal [7, 0, 3], balance(@user).values_at(:available, :reserved, :consumed)
    ran = false
    M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-2") { ran = true }
    assert_raises(E::InsufficientCredits) { M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "req-3") { flunk "must not run" } }
    assert ran
    assert_raises(E::Invalid) { M.with_hold(user: @user, feature: "ask_billie.answer", request_key: "bad key") { nil } }
  end

  test "free features are never charged even when someone prices them" do
    activate_pricing!(7)
    outcome = M.with_hold(user: @user, feature: "correction", request_key: "req-1") { :free }
    assert_equal "not_chargeable", outcome.status
    assert_equal 0, BillieCredits::Entry.count
  end
end
