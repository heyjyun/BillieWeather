require "test_helper"
require "support/billie_credits_helpers"

# Property-style test of the credit ledger: random operation sequences from fixed, printed seeds
# (CREDITS_PROPERTY_SEEDS=1,2 and CREDITS_PROPERTY_STEPS=200 override them) against an independent model kept
# in this file. After EVERY step:
#   - each grant: available + reserved + consumed + revoked + expired = units, no bucket negative,
#     a closed grant has no available units, and its buckets and status equal the model's;
#   - the wallet summary equals the model's totals;
#   - BillieCredits::Reconciliation finds no mismatch and no invariant violation.
# At the end everything is expired and every reservation must be settled, released or expired.
# The model takes only one thing from the database: WHICH grants a reservation or a negative adjustment
# drew from (the consumption order is tested in accounting_test.rb); every balance is computed here.
# Synthetic wallet, simulated clock, no provider.
class BillieCredits::LedgerPropertyTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  A = BillieCredits::Accounting
  E = BillieCredits::Errors
  SEEDS = (ENV["CREDITS_PROPERTY_SEEDS"] || "1,2,3,20261210,987654321").split(",").map(&:to_i)
  STEPS = (ENV["CREDITS_PROPERTY_STEPS"] || 90).to_i
  FEATURE = "insight.generate"

  ModelGrant = Struct.new(:units, :available, :reserved, :consumed, :revoked, :expired, :status, :expires_at)
  ModelHold = Struct.new(:allocations, :status, :expires_at, :settled, :charges, :reversed)

  setup do
    BillieCredits::PolicyStore.reset!
    @user = create(:onboarded_user)
    @developer = create(:onboarded_user)
    @admin_env = ENV["BILLIE_ADMIN_OWNER_IDS"]
    ENV["BILLIE_ADMIN_OWNER_IDS"] = @developer.finance_owner_uid
  end

  teardown do
    ENV["BILLIE_ADMIN_OWNER_IDS"] = @admin_env
    BillieCredits::PolicyStore.reset!
  end

  SEEDS.each_with_index do |seed, index|
    expiry = index.odd? ? nil : 10
    test "random sequence, seed #{seed}, #{expiry ? "expiry after #{expiry} days" : "expiry disabled"}" do
      run_sequence(seed, expiry)
    end
  end

  private

  def run_sequence(seed, expiry_days)
    puts "\n[credits property] seed=#{seed} steps=#{STEPS} expiry_days=#{expiry_days.inspect}"
    enable_expiry!(expiry_days) if expiry_days
    @rng = Random.new(seed)
    @grants = {}
    @holds = {}
    @replays = []
    @key = 0
    @clock = Time.current.change(usec: 0)
    @trace = []
    STEPS.times do |step|
      travel_to @clock
      action = pick_action
      @trace << "#{step}:#{action}"
      send(:"do_#{action}")
      check!("seed #{seed} step #{step} (#{action}); trace #{@trace.last(12).join(" ")}")
    end
    # Everything ends: far in the future the reaper and grant expiry leave nothing open.
    @clock += 400.days
    travel_to @clock
    do_expire_holds
    do_expire_grants
    check!("seed #{seed} final", final: true)
    assert_equal 0, BillieCredits::Reservation.held.count
    assert_empty BillieCredits::Reservation.pluck(:status) - %w[settled released expired]
    assert_equal 0, balance(@user)[:reserved]
    assert_equal 0, balance(@user)[:available] if expiry_days
  end

  def enable_expiry!(days)
    settings = BillieCredits::PolicyStore.settings("ledger").as_json
    settings["expiry"] = {"enabled" => true, "days_by_source" => settings.dig("expiry", "days_by_source").transform_values { days }}
    BillieCredits::PolicyStore.save!(kind: "ledger", settings: settings, actor: @developer, note: "property test")
  end

  ACTIONS = {grant: 12, reserve: 22, settle: 14, release: 8, reverse_charge: 6, revoke_full: 4, revoke_partial: 5, adjust_up: 3, adjust_down: 5,
             advance: 8, expire_holds: 5, expire_grants: 4, replay: 6, conflict: 3}.freeze

  def pick_action
    return :grant if @grants.empty?
    roll = @rng.rand(ACTIONS.values.sum)
    ACTIONS.each { |name, weight| return name if (roll -= weight).negative? }
  end

  def key(prefix) = "#{prefix}-#{@key += 1}"

  def past_expiry?(grant) = BillieCredits::Policy.expiry_enabled? && grant.expires_at && grant.expires_at <= @clock

  def spendable = @grants.values.select { |g| g.status == "active" && !past_expiry?(g) }.sum(&:available)

  # Units coming back to a grant: available on an open grant, otherwise taken with the grant's closing reason.
  def give_back(grant, units)
    if grant.status == "revoked" then grant.revoked += units
    elsif grant.status == "expired" || past_expiry?(grant) then grant.expired += units
    else grant.available += units
    end
  end

  def remember(&call) = @replays << call

  def do_grant
    units = @rng.rand(1..60)
    source = %w[promotional compensation referral].sample(random: @rng)
    args = {user: @user, source: source, units: units, idempotency_key: key("g")}
    result = A.grant!(**args)
    row = BillieCredits::Grant.find_by!(public_id: result["grant_id"])
    @grants[result["grant_id"]] = ModelGrant.new(units, units, 0, 0, 0, 0, "active", row.expires_at)
    remember { [A.grant!(**args), result] }
    @conflict = -> { A.grant!(**args, units: units + 1) }
  end

  def do_reserve
    units = @rng.rand(1..45)
    ttl = [60, 900, 3600, 86_400].sample(random: @rng)
    args = {user: @user, units: units, feature: FEATURE, idempotency_key: key("r"), ttl_seconds: ttl}
    if spendable < units
      assert_raises(E::InsufficientCredits) { A.reserve!(**args) }
      return
    end
    result = A.reserve!(**args)
    lines = BillieCredits::Entry.joins(:operation).where(billie_credit_operations: {public_id: result["operation_id"]}).order(:line).map { |e| [e.grant.public_id, e.units, e.kind] }
    assert_equal ["reserve"], lines.map(&:last).uniq
    assert_equal units, lines.sum { |l| l[1] }
    lines.each do |grant_id, taken, _|
      grant = @grants.fetch(grant_id)
      assert grant.status == "active" && !past_expiry?(grant), "reserved from a grant that is not spendable"
      assert_operator grant.available, :>=, taken
      grant.available -= taken
      grant.reserved += taken
    end
    @holds[result["reservation_id"]] = ModelHold.new(lines.map { |l| l.first(2) }, "held", @clock + ttl, 0, [], false)
    remember { [A.reserve!(**args), result] }
    @conflict = -> { A.reserve!(**args, units: units + 1) }
  end

  def held = @holds.select { |_id, hold| hold.status == "held" }

  def close_model(hold, charge, status)
    remaining = charge
    hold.allocations.each do |grant_id, units|
      grant = @grants.fetch(grant_id)
      spend = [remaining, units].min
      grant.reserved -= units
      grant.consumed += spend
      hold.charges << [grant_id, spend] if spend.positive?
      give_back(grant, units - spend)
      remaining -= spend
    end
    hold.status = status
    hold.settled = charge
  end

  def do_settle
    id, hold = held.to_a.sample(random: @rng)
    return do_reserve unless id
    total = hold.allocations.sum(&:last)
    charge = [0, total, @rng.rand(0..total)].sample(random: @rng)
    args = {user: @user, reservation_id: id, units: charge, idempotency_key: key("s")}
    if hold.expires_at <= @clock
      assert_raises(E::ReservationExpired) { A.settle!(**args) }
      return
    end
    assert_raises(E::Invalid) { A.settle!(**args, units: total + 1, idempotency_key: key("s")) }
    result = A.settle!(**args)
    close_model(hold, charge, charge.zero? ? "released" : "settled")
    assert_equal [charge, total - charge], result.values_at("settled_units", "released_units")
    remember { [A.settle!(**args), result] }
    @conflict = -> { A.settle!(**args, units: charge + 1) }
  end

  def do_release
    id, hold = held.to_a.sample(random: @rng)
    return do_reserve unless id
    args = {user: @user, reservation_id: id, idempotency_key: key("rel")}
    result = A.release!(**args)
    close_model(hold, 0, "released")
    remember { [A.release!(**args), result] }
    assert_raises(E::ReservationClosed) { A.release!(**args, idempotency_key: key("rel")) }
  end

  def do_reverse_charge
    id, hold = @holds.select { |_id, h| h.status == "settled" && !h.reversed }.to_a.sample(random: @rng)
    return do_settle unless id
    args = {user: @user, reservation_id: id, idempotency_key: key("rc"), actor: @developer, reason: "property"}
    result = A.reverse_charge!(**args)
    hold.charges.each do |grant_id, units|
      grant = @grants.fetch(grant_id)
      grant.consumed -= units
      give_back(grant, units)
    end
    hold.reversed = true
    assert_equal hold.settled, result["reversed_units"]
    remember { [A.reverse_charge!(**args), result] }
    assert_raises(E::ReservationClosed) { A.reverse_charge!(**args, idempotency_key: key("rc")) }
  end

  def do_revoke_full
    id, grant = @grants.to_a.sample(random: @rng)
    args = {user: @user, grant_id: id, idempotency_key: key("rv"), actor: @developer, reason: "property"}
    result = A.revoke_grant!(**args)
    assert_equal grant.available, result["revoked_units"]
    assert_equal grant.reserved, result["held_units"]
    grant.revoked += grant.available
    grant.available = 0
    grant.status = "revoked" if grant.status == "active"
    remember { [A.revoke_grant!(**args), result] }
  end

  def do_revoke_partial
    id, grant = @grants.to_a.sample(random: @rng)
    units = @rng.rand(1..30)
    args = {user: @user, grant_id: id, units: units, idempotency_key: key("rvp"), actor: @developer}
    result = A.revoke_grant!(**args)
    take = [units, grant.available].min
    assert_equal take, result["revoked_units"]
    grant.available -= take
    grant.revoked += take
    remember { [A.revoke_grant!(**args), result] }
    @conflict = -> { A.revoke_grant!(**args, units: units + 1) }
  end

  def do_adjust_up
    units = @rng.rand(1..25)
    args = {user: @user, units: units, actor: @developer, reason: "goodwill", idempotency_key: key("au")}
    result = A.adjust!(**args)
    row = BillieCredits::Grant.find_by!(public_id: result["grant_id"])
    @grants[result["grant_id"]] = ModelGrant.new(units, units, 0, 0, 0, 0, "active", row.expires_at)
    remember { [A.adjust!(**args), result] }
  end

  def do_adjust_down
    units = @rng.rand(1..35)
    args = {user: @user, units: -units, actor: @developer, reason: "correction", idempotency_key: key("ad")}
    if spendable < units
      assert_raises(E::InsufficientCredits) { A.adjust!(**args) }
      return
    end
    result = A.adjust!(**args)
    lines = BillieCredits::Entry.joins(:operation).where(billie_credit_operations: {public_id: result["operation_id"]}).map { |e| [e.grant.public_id, e.units, e.kind] }
    assert_equal ["revoke"], lines.map(&:last).uniq
    assert_equal units, lines.sum { |l| l[1] }
    lines.each do |grant_id, taken, _|
      grant = @grants.fetch(grant_id)
      assert grant.status == "active" && !past_expiry?(grant)
      grant.available -= taken
      grant.revoked += taken
    end
    remember { [A.adjust!(**args), result] }
  end

  def do_advance
    @clock += [30, 600, 7200, 86_400, 3 * 86_400, 6 * 86_400].sample(random: @rng)
    travel_to @clock
  end

  def do_expire_holds
    due = held.select { |_id, hold| hold.expires_at <= @clock }
    report = A.sweep_reservations!(batch: 3)
    assert_equal({expired: due.size, failed: 0, remaining: 0}, report.slice(:expired, :failed, :remaining))
    due.each_value { |hold| close_model(hold, 0, "expired") }
  end

  def do_expire_grants
    due = @grants.values.select { |g| g.status == "active" && past_expiry?(g) }
    assert_equal due.size, A.expire_grants!
    due.each do |grant|
      grant.expired += grant.available
      grant.available = 0
      grant.status = "expired"
    end
  end

  # An exact replay returns the stored result and changes nothing (check! compares every balance afterwards).
  def do_replay
    call = @replays.sample(random: @rng) or return
    entries = BillieCredits::Entry.count
    again, original = call.call
    assert again["replayed"]
    assert_equal original.except("replayed"), again.except("replayed")
    assert_equal entries, BillieCredits::Entry.count
  end

  def do_conflict
    return unless @conflict
    entries = BillieCredits::Entry.count
    assert_raises(E::Conflict) { @conflict.call }
    assert_equal entries, BillieCredits::Entry.count
  end

  def check!(where, final: false)
    wallet = BillieCredits::Wallet.find_by!(user: @user)
    rows = wallet.grants.index_by(&:public_id)
    assert_equal @grants.keys.sort, rows.keys.sort, where
    @grants.each do |id, model|
      row = rows.fetch(id)
      stored = [row.available_units, row.reserved_units, row.consumed_units, row.revoked_units, row.expired_units]
      assert_equal [model.available, model.reserved, model.consumed, model.revoked, model.expired], stored, "#{where}: grant #{id} buckets"
      assert_equal model.status, row.status, "#{where}: grant #{id} status"
      assert_equal row.units, stored.sum, "#{where}: grant #{id} is unbalanced"
      assert stored.none?(&:negative?), "#{where}: negative bucket"
      assert_equal 0, row.available_units, "#{where}: closed grant with available units" unless row.status == "active"
    end
    holds = wallet.reservations.index_by(&:public_id)
    @holds.each do |id, model|
      assert_equal [model.status, model.settled], [holds.fetch(id).status, holds.fetch(id).settled_units], "#{where}: reservation #{id}"
    end
    summary = balance(@user)
    assert_equal @grants.values.select { |g| g.status == "active" }.sum(&:available), summary[:available], where
    assert_equal @grants.values.sum(&:reserved), summary[:reserved], where
    assert_equal @grants.values.sum(&:consumed), summary[:consumed], where
    assert_equal @grants.values.sum(&:units), summary[:issued], where
    assert_equal held.values.sum { |h| h.allocations.sum(&:last) }, summary[:reserved], "#{where}: reserved units without an open hold"
    result = BillieCredits::Reconciliation.check(wallet, now: @clock)
    assert_empty result[:mismatches], where
    # An overdue hold is expected between reaper runs in this simulation; at the end none may remain.
    violations = final ? result[:violations] : result[:violations].reject { |v| v[:invariant] == "overdue_hold" }
    assert_empty violations, where
  end
end
