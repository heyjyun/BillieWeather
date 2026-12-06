require "test_helper"
require "support/billie_credits_helpers"

class BillieCredits::PolicyStoreTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  PS = BillieCredits::PolicyStore

  setup do
    PS.reset!
    @developer = create(:onboarded_user)
    @env = {"BILLIE_ADMIN_OWNER_IDS" => @developer.finance_owner_uid}
  end

  teardown { PS.reset! }

  test "seeds are provisional, earned credits never expire, and no purchase or price is active" do
    assert_equal "provisional", PS.seed("rewards")["status"]
    assert_equal "contributions/1", BillieCredits::RewardPolicy.version
    refute BillieCredits::Policy.expiry_enabled?
    assert_nil PS.seed("ledger").dig("expiry", "days_by_source", "contribution")
    refute BillieCredits::Policy.purchases_enabled?
    refute PS.seed("pricing")["active"]
    assert_equal 0, BillieCredits::PolicyVersion.count, "nothing is seeded into the database"
  end

  test "a developer save becomes the next audited version and takes effect" do
    with_credit_env(@env) do
      row = save_rewards_policy!(@developer, "activities" => {"basic_feedback" => 15})
      assert_equal "contributions/2", row.settings["version"]
    end
    assert_equal 15, BillieCredits::RewardPolicy.activities["basic_feedback"]
    assert_equal "contributions/2", BillieCredits::RewardPolicy.version
    assert BillieCredits::AuditEvent.exists?(action: "policy.update", actor_id: @developer.id, policy_version: "contributions/2")
    assert_equal %w[contributions/2 contributions/1], PS.history("rewards").map { |row| row[:version] }
  end

  test "refuses non-developers and policies that would enable purchases, price feedback or break limits" do
    assert_raises(BillieCredits::Errors::Forbidden) { PS.save!(kind: "rewards", settings: PS.seed("rewards"), actor: create(:onboarded_user)) }
    with_credit_env(@env) do
      ledger = PS.seed("ledger").as_json
      bad = [
        ["ledger", ledger.deep_merge("sources" => {"purchased" => {"issuable" => true}})],
        ["ledger", ledger.deep_merge("purchases" => {"enabled" => true})],
        ["ledger", ledger.merge("free_features" => ["ordinary_finance"])],
        ["pricing", PS.seed("pricing").as_json.merge("usd_per_credit" => 0.01)],
        ["pricing", PS.seed("pricing").as_json.deep_merge("features" => {"feedback_submission" => {"tier" => "x", "units" => 1}})],
        ["rewards", PS.seed("rewards").as_json.deep_merge("limits" => {"daily_issued_units" => -1})],
        ["rewards", PS.seed("rewards").as_json.deep_merge("eligibility" => {"honor_kinds" => ["everyone"]})],
        ["rewards", PS.seed("rewards").as_json.deep_merge("membership_change" => {"issued_credits" => "forfeit"})]
      ]
      bad.each do |kind, settings|
        assert_raises(BillieCredits::Errors::Invalid, kind) { PS.save!(kind: kind, settings: settings, actor: @developer) }
      end
    end
    assert_equal 0, BillieCredits::PolicyVersion.count
  end

  test "enabled expiry applies per-source days, and contribution credits keep none by default" do
    with_credit_env(@env) do
      ledger = PS.seed("ledger").as_json.deep_merge("expiry" => {"enabled" => true, "days_by_source" => {"promotional" => 30}})
      PS.save!(kind: "ledger", settings: ledger, actor: @developer)
    end
    user = create(:onboarded_user)
    BillieCredits::Accounting.grant!(user: user, source: "promotional", units: 10, idempotency_key: "g")
    assert_in_delta 30.days.from_now, BillieCredits::Grant.last.expires_at, 5
    assert_nil BillieCredits::Policy.expiry_days("contribution")
    assert_equal 1, BillieCredits::Accounting.expire_grants!(now: 31.days.from_now)
    grant = BillieCredits::Grant.find_by!(wallet: BillieCredits::Wallet.find_by!(user: user))
    assert_equal ["expired", 0, 10], [grant.status, grant.available_units, grant.expired_units]
    assert_equal 0, balance(user)[:available]
  end
end
