require "test_helper"
require "support/billie_credits_helpers"
require "support/billie_method_stub"

# Support Admin credit adjustment and its audit event are one unit (VL2-7, verification row 28; adapted from the
# verification lead's docs/campaigns/fable-deep-architecture/patches/vl2/b/vl2b_admin_credit_replay_test.rb).
class AdminBillieCreditsAdjustAuditTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieCreditsHelpers
  include BillieMethodStub

  setup do
    BillieCredits::PolicyStore.reset!
    @member = create(:onboarded_user)
    @developer = create(:onboarded_user)
    @env = {"BILLIE_ADMIN_OWNER_IDS" => @developer.finance_owner_uid}
    BillieCredits::Accounting.grant!(user: @member, source: "promotional", units: 77, idempotency_key: "seed")
  end

  def audits = BillieCredits::AuditEvent.where(action: "wallet.adjust", decision: "recorded").count

  test "an adjustment whose audit cannot be written does not move the balance, and the retry posts and audits it once" do
    with_credit_env(@env) do
      sign_in @developer
      params = {user_id: @member.id, units: -7, reason: "synthetic", idempotency_key: "adjust-audit-fail"}
      stub_method(BillieCredits::AuditEvent, :record!, ->(**) { raise ActiveRecord::StatementInvalid, "synthetic audit failure" }) do
        post "/supportadmin/credits/adjustments", params: params, as: :json
      rescue ActiveRecord::StatementInvalid
        nil # raised through the integration session: the request failed either way
      end
      assert_equal 77, balance(@member)[:available], "no balance change without its audit"
      assert_equal 0, audits
      assert_equal 0, BillieCredits::Operation.where(kind: "adjust").count

      sign_in @developer
      post "/supportadmin/credits/adjustments", params: params, as: :json
      assert_response :success
      assert_equal false, response.parsed_body["replayed"]
      assert_equal 70, balance(@member)[:available]
      assert_equal 1, audits

      post "/supportadmin/credits/adjustments", params: params, as: :json
      assert_response :success
      assert_equal true, response.parsed_body["replayed"]
      assert_equal [70, 1], [balance(@member)[:available], audits], "a replay neither re-posts nor re-audits"
    end
  end
end
