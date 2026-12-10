require "test_helper"
require "support/billie_credits_helpers"

class BillieCreditsIntegrationTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieCreditsHelpers

  setup do
    BillieCredits::PolicyStore.reset!
    @member = founding_member!
    @other = create(:onboarded_user)
    @developer = create(:onboarded_user)
    @env = {"BILLIE_ADMIN_OWNER_IDS" => @developer.finance_owner_uid}
    BillieCredits::Accounting.grant!(user: @other, source: "promotional", units: 77, idempotency_key: "other")
    @claim = BillieCredits::RewardClaims.submit!(user: @member, contribution_ref: "feedback:9", activities: %w[basic_feedback], policy_version: BillieCredits::RewardPolicy.version)
  end

  # Production-like flag evaluation: the feature is on only when BILLIE_FEATURE_BILLIE_CREDITS=1.
  def as_production
    BillieCredits::Feature.singleton_class.send(:alias_method, :__local_environment?, :local_environment?)
    BillieCredits::Feature.define_singleton_method(:local_environment?) { false }
    yield
  ensure
    BillieCredits::Feature.singleton_class.send(:alias_method, :local_environment?, :__local_environment?)
  end

  def bearer(user) = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}

  test "web and client endpoints return only the signed-in owner's wallet" do
    sign_in @member
    get "/app/credits"
    assert_response :success
    body = response.parsed_body
    assert_equal ["billie-credits/1", 0, 10, true], body.values_at("contract", "available").push(body["pending_rewards"], body.dig("membership", "contribution_rewards"))
    assert_equal false, body.dig("get_credits", "available")
    get "/app/credits/rewards", params: {user_id: @other.id}
    assert_equal [@claim.public_id], response.parsed_body["rewards"].map { |c| c["id"] }
    %w[grants entries reservations].each { |part|
      get("/app/credits/#{part}")
      assert_response :success
    }
    assert_includes response.headers["Cache-Control"], "no-store"

    get "/api/client/v1/credits", headers: bearer(@other)
    assert_equal 77, response.parsed_body["available"]
    get "/api/client/v1/credits/entries", headers: bearer(@other)
    assert_equal ["issue"], response.parsed_body["entries"].map { |e| e["kind"] }
    get "/api/client/v1/credits"
    assert_response :unauthorized
  end

  test "routes disappear while the flag is off in production" do
    sign_in @member
    as_production do
      with_credit_env("BILLIE_FEATURE_BILLIE_CREDITS" => nil) do
        refute BillieCredits::Feature.enabled?
        get "/app/credits"
        assert_response :not_found
        get "/app/settings/account"
        assert_select "#settings-plan-credits", count: 0
        assert_raises(BillieCredits::Errors::Disabled) { BillieCredits::Accounting.grant!(user: @member, source: "promotional", units: 1, idempotency_key: "off") }
      end
      with_credit_env("BILLIE_FEATURE_BILLIE_CREDITS" => "1") do
        sign_in @member
        get "/app/credits"
        assert_response :success
      end
    end
  end

  test "there is no API through which an ordinary user can obtain contribution credits" do
    sign_in @other
    post "/app/credits/rewards", params: {activities: ["evaluation_contribution"], units: 1000}
    assert_includes [404, 405], response.status
    sign_in @other
    post "/supportadmin/credits/claims/#{@claim.public_id}/validate"
    assert_response :not_found
    sign_in @other
    post "/supportadmin/credits/adjustments", params: {user_id: @other.id, units: 1000, reason: "x", idempotency_key: "k"}
    assert_response :not_found
    sign_in @other
    get "/supportadmin/credits/policies"
    assert_response :not_found
    assert_equal 77, balance(@other)[:available]
    assert_equal 0, BillieCredits::Grant.where(source: "contribution").count
  end

  test "developer review queue validates and issues, and policies are editable" do
    with_credit_env(@env) do
      sign_in @developer
      get "/supportadmin/credits"
      assert_response :success
      assert_includes response.body, @claim.public_id.first(8)
      post "/supportadmin/credits/claims/#{@claim.public_id}/validate", params: {quality_adjustment_percent: 0}, as: :json
      assert_response :success
      assert_equal ["issued", 10], response.parsed_body.values_at("status", "approved_units")
      post "/supportadmin/credits/claims/#{@claim.public_id}/reverse", params: {reason: "test reversal"}, as: :json
      assert_equal "reversed", response.parsed_body["status"]
      get "/supportadmin/credits/reconciliation"
      assert response.parsed_body["ok"]
      get "/supportadmin/credits/analytics"
      assert_response :success
      get "/supportadmin/credits/policies"
      assert_response :success
      settings = BillieCredits::PolicyStore.settings("rewards").as_json.deep_merge("activities" => {"basic_feedback" => 12})
      post "/supportadmin/credits/policies/rewards", params: {settings: settings.to_json, note: "raise basic"}
      assert_response :see_other
      assert_equal 12, BillieCredits::RewardPolicy.activities["basic_feedback"]
      post "/supportadmin/credits/policies/ledger", params: {settings: "{}"}, as: :json
      assert_response :unprocessable_entity
    end
  end

  test "a replayed admin adjustment returns the original result and writes no second audit event" do
    with_credit_env(@env) do
      sign_in @developer
      params = {user_id: @other.id, units: -7, reason: "synthetic correction", idempotency_key: "adjust-replay-1"}
      audits = -> { BillieCredits::AuditEvent.where(action: "wallet.adjust", user_id: @other.id).count }
      assert_difference(audits, 1) { post "/supportadmin/credits/adjustments", params: params, as: :json }
      assert_response :success
      first = response.parsed_body
      refute first["replayed"]
      assert_no_difference(audits) { post "/supportadmin/credits/adjustments", params: params, as: :json }
      assert_response :success
      assert response.parsed_body["replayed"]
      assert_equal first["operation_id"], response.parsed_body["operation_id"]
      assert_equal 70, balance(@other)[:available]
      grant = params.merge(units: 5, idempotency_key: "adjust-replay-2")
      assert_difference(audits, 1) do
        post "/supportadmin/credits/adjustments", params: grant, as: :json
        post "/supportadmin/credits/adjustments", params: grant, as: :json
      end
      assert_equal 75, balance(@other)[:available]
    end
  end

  test "Settings shows Plan & Credits with the Founding Member panel, and AI Insight shows the balance" do
    sign_in @member
    get "/app/settings/account"
    assert_response :success
    assert_select "#settings-plan-credits"
    assert_select "#settings-founding-member", text: /Help shape the future of BillieWeather\./
    assert_includes response.body, "Answer &amp; Earn Credits"
    assert_includes response.body, "Exclusive to Founding Members"
    assert_includes response.body, "You&#39;re not just using Billie. You&#39;re helping build it."
    assert_select "#settings-plan-credits button[disabled]", text: "Get Credits"
    sign_out @member
    sign_in @other
    get "/app/settings/account"
    assert_select "#settings-plan-credits [data-credits-available]", text: "77"
    assert_select "#settings-founding-member", count: 0
    get "/app/insights"
    assert_select "#insight-credits-balance [data-credits-available]", text: "77"
  end
end
