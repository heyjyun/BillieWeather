require "test_helper"

# PWA-184: Bullet Train's platform OAuth authorization-code flow is off unless BILLIE_PLATFORM_OAUTH=enabled,
# and even when enabled it never approves silently.
class PlatformOAuthGateTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"
  REDIRECT = "https://attacker.example/callback"

  setup do
    @previous = ENV["BILLIE_PLATFORM_OAUTH"]
    ENV.delete("BILLIE_PLATFORM_OAUTH")
    @user = create(:onboarded_user, email: "oauth-gate@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    @application = create(:platform_application, team: @user.teams.first, redirect_uri: REDIRECT)
  end

  teardown { @previous.nil? ? ENV.delete("BILLIE_PLATFORM_OAUTH") : ENV["BILLIE_PLATFORM_OAUTH"] = @previous }

  def authorize_params
    {client_id: @application.uid, response_type: "code", redirect_uri: REDIRECT, scope: "read"}
  end

  def sign_in_by_form
    post "/users/sign_in", params: {user: {email: @user.email, password: PASSWORD}}
  end

  test "the authorization endpoints answer 404 by default, signed in or not" do
    get "/oauth/authorize", params: authorize_params
    assert_response :not_found
    sign_in_by_form
    get "/oauth/authorize", params: authorize_params
    assert_response :not_found
    post "/oauth/authorize", params: authorize_params
    assert_response :not_found
    get "/oauth/authorize/native", params: {code: "x"}
    assert_response :not_found
    assert_equal 0, Doorkeeper.config.access_grant_model.where(resource_owner_id: @user.id).count
  end

  test "the authorization_code grant at /oauth/token answers 404 by default" do
    post "/oauth/token", params: {grant_type: "authorization_code", code: "x", client_id: @application.uid,
                                  client_secret: @application.secret, redirect_uri: REDIRECT}
    assert_response :not_found
  end

  test "when enabled the person sees a consent screen instead of an automatic redirect with a code" do
    ENV["BILLIE_PLATFORM_OAUTH"] = "enabled"
    sign_in_by_form
    get "/oauth/authorize", params: authorize_params
    assert_response :success
    assert_no_match(/code=/, response.headers["Location"].to_s)
    assert_includes response.body, @application.name
    assert_equal 0, Doorkeeper.config.access_grant_model.where(resource_owner_id: @user.id).count
  end
end
