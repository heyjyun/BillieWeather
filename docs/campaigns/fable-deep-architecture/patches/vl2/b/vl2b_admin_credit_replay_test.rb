require "test_helper"
require "support/billie_credits_helpers"
require_relative "../support/billie_method_stub"

# VL2-b adversarial: row 28. Replays of the other admin credit actions, and adjust when the audit write fails.
class Vl2bAdminCreditReplayTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieCreditsHelpers
  include BillieMethodStub

  setup do
    BillieCredits::PolicyStore.reset!
    @member = founding_member!
    @other = create(:onboarded_user)
    @developer = create(:onboarded_user)
    @env = {"BILLIE_ADMIN_OWNER_IDS" => @developer.finance_owner_uid}
    BillieCredits::Accounting.grant!(user: @other, source: "promotional", units: 77, idempotency_key: "other")
    @claim = BillieCredits::RewardClaims.submit!(user: @member, contribution_ref: "feedback:9", activities: %w[basic_feedback], policy_version: BillieCredits::RewardPolicy.version)
  end

  def audits(action) = BillieCredits::AuditEvent.where(action: action).where.not(decision: "denied").count
  def denied(action) = BillieCredits::AuditEvent.where(action: action, decision: "denied").count

  test "validate/issue, reverse and reject replays write one audit each and never re-issue" do
    with_credit_env(@env) do
      sign_in @developer
      2.times { post "/supportadmin/credits/claims/#{@claim.public_id}/validate", params: {quality_adjustment_percent: 0}, as: :json }
      puts "validate replay status=#{response.status} body=#{response.body[0, 120]} denied_audits=#{denied("claim.validate")}"
      assert_equal 1, audits("claim.validate")
      assert_equal 1, audits("claim.issue")
      assert_equal 1, BillieCredits::Grant.where(source: "contribution").count
      2.times { post "/supportadmin/credits/claims/#{@claim.public_id}/reverse", params: {reason: "r"}, as: :json }
      assert_response :success
      assert_equal 1, audits("claim.reverse")
      claim2 = BillieCredits::RewardClaims.submit!(user: @member, contribution_ref: "feedback:10", activities: %w[basic_feedback], policy_version: BillieCredits::RewardPolicy.version)
      2.times { post "/supportadmin/credits/claims/#{claim2.public_id}/reject", params: {reason: "r"}, as: :json }
      assert_response :success
      assert_equal 1, audits("claim.reject")
    end
  end

  test "adjust whose audit write fails: credits move, then a replay never audits it" do
    with_credit_env(@env) do
      sign_in @developer
      params = {user_id: @other.id, units: -7, reason: "synthetic", idempotency_key: "adjust-audit-fail"}
      status = nil
      stub_method(BillieCredits::AuditEvent, :record!, ->(**) { raise ActiveRecord::StatementInvalid, "synthetic audit failure" }) do
        post "/supportadmin/credits/adjustments", params: params, as: :json
        status = response.status
      rescue ActiveRecord::StatementInvalid
        status = "raised"
      end
      sign_in @developer
      post "/supportadmin/credits/adjustments", params: params, as: :json
      puts "first=#{status} replay=#{response.status} replayed=#{response.parsed_body["replayed"]} balance=#{balance(@other)[:available]} audits=#{audits("wallet.adjust")}"
      assert_equal 1, audits("wallet.adjust"), "a committed adjustment of -7 has no audit event"
    end
  end
end
