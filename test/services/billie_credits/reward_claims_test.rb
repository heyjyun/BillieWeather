require "test_helper"
require "support/billie_credits_helpers"

class BillieCredits::RewardClaimsTest < ActiveSupport::TestCase
  include BillieCreditsHelpers

  RC = BillieCredits::RewardClaims
  E = BillieCredits::Errors

  setup do
    BillieCredits::PolicyStore.reset!
    @member = founding_member!
    @developer = create(:onboarded_user)
    @env = {"BILLIE_ADMIN_OWNER_IDS" => @developer.finance_owner_uid}
  end

  teardown { BillieCredits::PolicyStore.reset! }

  def submit(user = @member, ref: "feedback:1", activities: %w[basic_feedback expected_behavior], **options)
    RC.submit!(user: user, contribution_ref: ref, activities: activities, policy_version: BillieCredits::RewardPolicy.version, **options)
  end

  test "a founding member's claim is priced by the server, validated, issued once and reconciled" do
    claim = submit
    assert_equal ["pending", 30], [claim.status, claim.quoted_units]
    assert_equal 30, balance(@member)[:pending_rewards]
    with_credit_env(@env) do
      RC.validate!(claim: claim, reviewer: @developer, activities: %w[basic_feedback])
      issued = RC.issue!(claim: claim, actor: @developer)
      assert_equal ["issued", 10], [issued.status, issued.approved_units]
      assert_equal issued.id, RC.issue!(claim: claim, actor: @developer).id
    end
    assert_equal [10, 0], balance(@member).values_at(:available, :pending_rewards)
    assert_equal 1, BillieCredits::Grant.where(source: "contribution").count
    claim.reload
    assert_equal [claim.submitted_honor_id] * 3, [claim.submitted_honor_id, claim.validated_honor_id, claim.issued_honor_id]
    assert_equal %w[claim.submit claim.validate claim.issue], BillieCredits::AuditEvent.where(subject_id: claim.id).order(:id).pluck(:action)
    assert BillieCredits::Reconciliation.check(BillieCredits::Wallet.find_by!(user: @member))[:ok]
  end

  test "ordinary users and patrons cannot claim, and the denial is audited" do
    ordinary = create(:onboarded_user)
    assert_raises(E::Ineligible) { submit(ordinary) }
    patron = create(:onboarded_user)
    Community::Honor.grant!(user: patron, kind: "founding_patron", by: nil, payment_method: "other", confirmed_at: Time.current)
    assert_raises(E::Ineligible) { submit(patron) }
    assert_equal 0, BillieCredits::RewardClaim.count
    assert_equal 2, BillieCredits::AuditEvent.where(action: "claim.submit", decision: "denied", reason: "not_founding_member").count
  end

  test "eligibility is rechecked at validation and issuance; earned credits survive membership loss" do
    first = submit(ref: "feedback:a")
    second = submit(ref: "feedback:b", activities: %w[basic_feedback])
    with_credit_env(@env) do
      RC.validate!(claim: first, reviewer: @developer)
      RC.issue!(claim: first, actor: @developer)
      RC.validate!(claim: second, reviewer: @developer)
      Community::Honor.active.find_by!(user: @member).revoke!(by: @developer, reason: "ended")
      assert_raises(E::Ineligible) { RC.issue!(claim: second, actor: @developer) }
    end
    assert_equal "validated", second.reload.status
    assert_equal 30, balance(@member)[:available], "issued credits are preserved"
    assert BillieCredits::AuditEvent.exists?(action: "membership.revoked", user_id: @member.id)
    assert BillieCredits::AuditEvent.exists?(action: "claim.issue", decision: "denied", reason: "not_founding_member")
  end

  test "submission is idempotent per contribution and refuses changed activities or stale policy" do
    claim = submit
    assert_equal claim.id, submit.id
    assert_raises(E::Conflict) { submit(activities: %w[basic_feedback]) }
    assert_raises(E::PolicyMismatch) { RC.submit!(user: @member, contribution_ref: "x", activities: [], policy_version: "contributions/0") }
    assert_raises(E::Invalid) { submit(ref: "y", activities: %w[uploaded_private_data]) }
  end

  test "duplicate content is rejected or flagged for review per policy" do
    digest = Digest::SHA256.hexdigest("same text")
    submit(ref: "f:1", content_digest: digest)
    assert_raises(E::Duplicate) { submit(ref: "f:2", content_digest: digest) }
    with_credit_env(@env) { save_rewards_policy!(@developer, "duplicates" => {"handling" => "review"}) }
    claim = RC.submit!(user: @member, contribution_ref: "f:3", activities: %w[basic_feedback expected_behavior], policy_version: BillieCredits::RewardPolicy.version, content_digest: digest)
    assert_includes claim.suspicion_flags, "duplicate"
  end

  test "rate limits and daily caps are configurable" do
    with_credit_env(@env) { save_rewards_policy!(@developer, "limits" => {"submissions_per_hour" => 2, "daily_issued_units" => 15}) }
    a = submit(ref: "r:1", activities: %w[basic_feedback])
    b = submit(ref: "r:2", activities: %w[basic_feedback])
    assert_raises(E::RateLimited) { submit(ref: "r:3") }
    with_credit_env(@env) do
      RC.issue!(claim: RC.validate!(claim: a, reviewer: @developer), actor: @developer)
      RC.validate!(claim: b, reviewer: @developer)
      assert_raises(E::CapReached) { RC.issue!(claim: b, actor: @developer) }
    end
    assert_equal 10, balance(@member)[:available]
  end

  test "only developers review, never their own claims, within the quality range" do
    claim = submit
    assert_raises(E::Forbidden) { RC.validate!(claim: claim, reviewer: create(:onboarded_user)) }
    Community::Honor.grant!(user: @developer, kind: "founding_member", by: nil)
    own = submit(@developer, ref: "own")
    with_credit_env(@env) do
      assert_raises(E::Forbidden) { RC.validate!(claim: own, reviewer: @developer) }
      assert_raises(E::Invalid) { RC.validate!(claim: claim, reviewer: @developer, quality_adjustment_percent: 90) }
      assert_raises(E::Invalid) { RC.validate!(claim: claim, reviewer: @developer, activities: %w[evaluation_contribution]) }
      validated = RC.validate!(claim: claim, reviewer: @developer, quality_adjustment_percent: 50)
      assert_equal 45, validated.approved_units
    end
  end

  test "reversal revokes unspent units, keeps spent units spent, and is audited" do
    claim = submit(activities: %w[basic_feedback detailed_description])
    with_credit_env(@env) { RC.issue!(claim: RC.validate!(claim: claim, reviewer: @developer), actor: @developer) }
    hold = BillieCredits::Accounting.reserve!(user: @member, units: 10, feature: "insight.generate", idempotency_key: "spend")
    BillieCredits::Accounting.settle!(user: @member, reservation_id: hold["reservation_id"], units: 10, idempotency_key: "spend-s")
    with_credit_env(@env) do
      reversed = RC.reverse!(claim: claim, reviewer: @developer, reason: "fraud")
      assert_equal ["reversed", 20], [reversed.status, reversed.reversed_units]
    end
    assert_equal [0, 10], balance(@member).values_at(:available, :consumed)
    assert BillieCredits::Reconciliation.check(BillieCredits::Wallet.find_by!(user: @member))[:ok]
  end

  test "automated settlement issues clean low-risk claims and leaves the rest for manual review" do
    with_credit_env(@env) { save_rewards_policy!(@developer, "settlement" => {"mode" => "automated"}) }
    auto = submit(ref: "auto", activities: %w[basic_feedback expected_behavior])
    assert_equal ["issued", "automated", 30], [auto.status, auto.review_mode, auto.approved_units]
    manual = submit(ref: "manual", activities: %w[reproducible_bug])
    assert_equal "pending", manual.status
    assert_equal 30, balance(@member)[:available]
  end

  test "membership_change open_claims reject closes open claims when membership ends" do
    with_credit_env(@env) { save_rewards_policy!(@developer, "membership_change" => {"open_claims" => "reject"}) }
    claim = submit
    Community::Honor.active.find_by!(user: @member).revoke!(by: nil, reason: "ended")
    assert_equal ["rejected", "membership_ended"], claim.reload.values_at(:status, :rejection_reason)
  end
end
