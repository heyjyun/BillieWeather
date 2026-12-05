require "test_helper"
require_relative "../support/billie_method_stub"

# Developer AI Ledger Access (clients/universal/src/services/ai/ledgerAccess.ts) re-verifies, at every
# device-AI execution that carries ledger data, that GET /api/client/v1/account answers
# `development_operator: true` for the current session token. That answer is the server-side authority:
# authenticated, derived from User#developer? (BILLIE_ADMIN_OWNER_IDS) on every request, and sent only in
# Rails development. The device AI itself reads only the Mac's local ledger; no endpoint serves ledger
# data to it.
class ClientApiDevelopmentOperatorTest < ActionDispatch::IntegrationTest
  include BillieMethodStub

  PASSWORD = "a-long-test-password-1"
  DEVELOPMENT = ActiveSupport::EnvironmentInquirer.new("development")
  PRODUCTION = ActiveSupport::EnvironmentInquirer.new("production")

  setup do
    @admin = create(:onboarded_user, email: "operator@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    @member = create(:onboarded_user, email: "member@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    @previous_admins = ENV["BILLIE_ADMIN_OWNER_IDS"]
    ENV["BILLIE_ADMIN_OWNER_IDS"] = @admin.reload.finance_owner_uid
  end

  teardown { ENV["BILLIE_ADMIN_OWNER_IDS"] = @previous_admins }

  def token_for(user)
    post "/api/client/v1/session", params: {email: user.email, password: PASSWORD}, as: :json
    assert_response :created
    response.parsed_body.fetch("token")
  end

  def account_with(token, environment)
    stub_method(Rails, :env, environment) do
      get "/api/client/v1/account", headers: (token ? {"Authorization" => "Bearer #{token}"} : {}), as: :json
    end
    response.parsed_body
  end

  test "development answers true only for an allowlisted account, re-derived on every request" do
    admin_token = token_for(@admin)
    member_token = token_for(@member)
    assert_equal true, account_with(admin_token, DEVELOPMENT).dig("account", "development_operator")
    assert_equal false, account_with(member_token, DEVELOPMENT).dig("account", "development_operator")

    # Mid-session revocation: the same, still valid token is no longer an operator once removed.
    ENV["BILLIE_ADMIN_OWNER_IDS"] = ""
    assert_equal false, account_with(admin_token, DEVELOPMENT).dig("account", "development_operator")
    assert_response :success
  end

  test "outside development the flag is never sent, even for an allowlisted account" do
    admin_token = token_for(@admin)
    body = account_with(admin_token, PRODUCTION)
    assert_response :success
    refute body.fetch("account").key?("development_operator")
  end

  test "a direct request without a valid session gets no account and no operator flag" do
    [nil, "forged-token"].each do |token|
      body = account_with(token, DEVELOPMENT)
      assert_response :unauthorized
      assert_nil body["account"]
      refute_includes response.body, "development_operator"
    end
  end
end
