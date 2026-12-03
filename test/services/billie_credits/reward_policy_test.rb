require "test_helper"

class BillieCredits::RewardPolicyTest < ActiveSupport::TestCase
  setup do
    @member = create(:onboarded_user)
    @grant = Community::Honor.grant!(user: @member, kind: "founding_member", by: nil)
  end

  test "quotes each optional contribution once and refuses caller-invented prices" do
    quote = BillieCredits::RewardPolicy.quote(user: @member, activities: %w[basic_feedback expected_behavior expected_behavior])
    assert_equal({"basic_feedback" => 10, "expected_behavior" => 20}, quote[:items])
    assert_equal 30, quote[:potential]
    assert_equal 0, BillieCredits::RewardPolicy.quote(user: @member, activities: [])[:potential]
    assert_raises(KeyError) { BillieCredits::RewardPolicy.quote(user: @member, activities: ["uploaded_private_data"]) }
  end

  test "revoked membership is rejected even with cached badges" do
    @member.community_honors.load
    first_admin = create(:onboarded_user)
    @grant.revoke!(by: first_admin, reason: "membership ended")
    @grant.revoke!(by: nil, reason: "duplicate request")
    assert_equal [first_admin.id, "membership ended"], [@grant.reload.revoked_by_id, @grant.revoke_reason]
    assert_raises(Community::MembershipEntitlements::Ineligible) { BillieCredits::RewardPolicy.quote(user: @member, activities: ["basic_feedback"]) }
  end

  test "ordinary members and patrons without the founding member grant are ineligible" do
    user = create(:onboarded_user)
    assert_raises(Community::MembershipEntitlements::Ineligible) { BillieCredits::RewardPolicy.quote(user: user, activities: []) }
    Community::Honor.grant!(user: user, kind: "founding_patron", by: nil, payment_method: "other", confirmed_at: Time.current)
    refute Community::MembershipEntitlements.contribution_rewards?(user)
  end
end
