require "test_helper"

class BillieCredits::LedgerTest < ActiveSupport::TestCase
  setup do
    @wallet = BillieCredits::Ledger.new
    @wallet.append(id: "g", type: "grant", source: "promotional", units: 100)
    @hold = {id: "r", type: "reserve", grant: "g", units: 60}
  end

  test "settlement releases unused credits; replay and reversal preserve conservation" do
    @wallet.append(@hold).append(@hold)
    assert_equal 40, @wallet.balances[:available]
    @wallet.append(id: "s", type: "settle", reservation: "r", units: 45)
    assert_equal({issued: 100, available: 55, reserved: 0, consumed: 45, revoked: 0}, @wallet.balances)
    @wallet.append(id: "v", type: "reverse_charge", settlement: "s")
    assert_equal 100, @wallet.balances[:available]
    replay = BillieCredits::Ledger.new
    @wallet.entries.each { |e| replay.append(e) }
    assert_equal @wallet.balances, replay.balances
    assert_raises(BillieCredits::Ledger::Invalid) { @wallet.append(id: "w", type: "reverse_charge", settlement: "s") }
  end

  test "replay compares JSON types and a rejected posting leaves the projected history intact" do
    original_grant = @wallet.entries.first
    @wallet.append(original_grant)
    assert_raises(BillieCredits::Ledger::Invalid) { @wallet.append(original_grant.merge("units" => 100.0)) }
    assert_equal [original_grant], @wallet.entries
    zero_charge = {id: "nothing", type: "settle", reservation: "r", units: 0}
    @wallet.append(@hold).append(zero_charge).append(zero_charge)
    assert_raises(BillieCredits::Ledger::Invalid) { @wallet.append(zero_charge.merge(units: 0.0)) }
    assert_equal 3, @wallet.entries.size
    assert_equal({issued: 100, available: 100, reserved: 0, consumed: 0, revoked: 0}, @wallet.balances)
    rebuilt = BillieCredits::Ledger.new
    @wallet.entries.each { |event| rebuilt.append(event) }
    assert_equal @wallet.balances, rebuilt.balances
  end

  test "one simulated task reserves across grants, settles partially and reverses every allocation together" do
    @wallet.append(id: "other", type: "grant", source: "subscription", units: 20)
    allocation = [@hold, {id: "extra", type: "reserve", grant: "other", units: 10}]
    settlement = [{id: "s1", type: "settle", reservation: "r", units: 55},
                  {id: "s2", type: "settle", reservation: "extra", units: 4}]
    reserved = @wallet.project_batch(allocation)
    charged = reserved.project_batch(settlement)
    assert_equal [120, 0, 0], @wallet.balances.values_at(:available, :reserved, :consumed)
    assert_equal [50, 70, 0], reserved.balances.values_at(:available, :reserved, :consumed)
    assert_equal [61, 0, 59], charged.balances.values_at(:available, :reserved, :consumed)
    assert_equal charged.entries, charged.project_batch(allocation + settlement).entries
    recovered = charged.project_batch([{id: "rev1", type: "reverse_charge", settlement: "s1"},
                                       {id: "rev2", type: "reverse_charge", settlement: "s2"}])
    assert_equal @wallet.balances, recovered.balances
    assert_equal recovered.balances, BillieCredits::Ledger.new.project_batch(recovered.entries).balances
    invalid = settlement.last.merge(units: 11)
    assert_raises(BillieCredits::Ledger::Invalid) { reserved.project_batch([settlement.first, invalid]) }
    assert_equal [50, 70, 0], reserved.balances.values_at(:available, :reserved, :consumed)
    assert_equal 4, reserved.entries.size
  end

  test "declined spending and conflicting retries leave the wallet untouched" do
    @wallet.append(@hold)
    forbidden = [@hold.merge(units: 61), @hold.merge(id: "r2", units: 41),
      {id: "s", type: "settle", reservation: "r", units: 61}, @hold.merge(id: "n", units: -1)]
    forbidden.each { |event| assert_raises(BillieCredits::Ledger::Invalid) { @wallet.append(event) } }
    @wallet.append(id: "cancel", type: "release", reservation: "r")
    assert_equal 100, @wallet.balances[:available]
    @wallet.append(id: "revoke", type: "revoke_grant", grant: "g")
    assert_equal 100, @wallet.balances[:revoked]
    assert_equal 0, @wallet.balances[:available]
  end
end
