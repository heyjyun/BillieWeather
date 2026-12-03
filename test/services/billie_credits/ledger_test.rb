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
