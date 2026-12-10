require "test_helper"
require "support/billie_credits_helpers"

# VL2-D: real-concurrency checks of Metering.with_hold (4f7195b9 has none). Own connections per thread, no
# wrapping transaction. Synthetic users only. Place under test/services/billie_credits/ in an export.
class BillieCredits::VL2DMeteringRaceTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  self.use_transactional_tests = false

  setup { BillieCredits::PolicyStore.reset! }

  teardown do
    %w[billie_credit_entries billie_credit_operations billie_credit_reservations billie_credit_grants billie_credit_reward_claims
      billie_credit_audit_events billie_credit_wallets billie_credit_policy_versions].each { |t| ActiveRecord::Base.connection.execute("DELETE FROM #{t}") }
    User.where(id: Array(@users).map(&:id)).destroy_all
    BillieCredits::PolicyStore.reset!
  end

  def race(count)
    pool = ActiveRecord::Base.connection_pool
    pool.release_connection
    barrier = Concurrent::CyclicBarrier.new(count)
    threads = Array.new(count) do |index|
      Thread.new do
        Thread.current.report_on_exception = false
        pool.with_connection do
          raise "barrier" unless barrier.wait(15)
          begin
            yield index
          rescue => error
            error
          end
        end
      end
    end
    threads.map { |t| t.join(90) or raise("racer hung"); t.value }
  ensure
    threads&.each { |t| t.kill if t.alive? }
  end

  def pricing!(developer, units)
    with_credit_env("BILLIE_ADMIN_OWNER_IDS" => developer.finance_owner_uid) do
      settings = BillieCredits::PolicyStore.settings("pricing").as_json
      settings["active"] = true
      settings["features"]["ask_billie.answer"] = {"tier" => "standard", "units" => units}
      BillieCredits::PolicyStore.save!(kind: "pricing", settings: settings, actor: developer, note: "vl2d race")
    end
  end

  test "two concurrent first attempts under one request key charge exactly once" do
    user = create(:onboarded_user)
    developer = create(:onboarded_user)
    @users = [user, developer]
    pricing!(developer, 7)
    BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 50, idempotency_key: "g")
    results = race(2) do |i|
      BillieCredits::Metering.with_hold(user: user, feature: "ask_billie.answer", request_key: "same") do |hold|
        hold.charge = 7
        sleep 0.2
        :"run#{i}"
      end
    end
    summary = BillieCredits::WalletSummary.summary(user)
    puts "VL2D-RACE same-key: #{results.map { |r| r.is_a?(Exception) ? r.class.name : [r.status, r.charged_units] }.inspect}"
    assert_equal [43, 0, 7], summary.values_at(:available, :reserved, :consumed), results.inspect
    assert_equal 1, BillieCredits::Entry.where(kind: "settle").count
    assert BillieCredits::Reconciliation.check(BillieCredits::Wallet.find_by!(user: user))[:ok]
  end

  test "two concurrent attempts where one fails: no double charge, no stranded hold" do
    user = create(:onboarded_user)
    developer = create(:onboarded_user)
    @users = [user, developer]
    pricing!(developer, 7)
    BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 50, idempotency_key: "g")
    results = race(2) do |i|
      BillieCredits::Metering.with_hold(user: user, feature: "ask_billie.answer", request_key: "same") do
        sleep(i.zero? ? 0.1 : 0.4)
        raise Timeout::Error if i.zero?
        :ok
      end
    end
    puts "VL2D-RACE fail/succeed: #{results.map { |r| r.is_a?(Exception) ? r.class.name : [r.status, r.charged_units] }.inspect}"
    summary = BillieCredits::WalletSummary.summary(user)
    assert_operator summary[:consumed], :<=, 7
    puts "VL2D-RACE fail/succeed ledger: consumed=#{summary[:consumed]} reserved=#{summary[:reserved]} held=#{BillieCredits::Reservation.held.count}"
    assert_equal 50, summary[:available] + summary[:reserved] + summary[:consumed]
    assert BillieCredits::Reconciliation.check(BillieCredits::Wallet.find_by!(user: user))[:ok]
  end
end
