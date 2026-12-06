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

  def race(count = 2)
    barrier = Concurrent::CyclicBarrier.new(count)
    threads = Array.new(count) do |index|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          barrier.wait
          yield index
        rescue => error
          error
        end
      end
    end
    threads.map(&:value)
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
end
