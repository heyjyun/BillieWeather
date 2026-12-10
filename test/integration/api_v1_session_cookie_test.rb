require "test_helper"

# /api/v1 is an ActionController::API tree: it has no CSRF verification. Bullet Train's base let it fall back to
# the browser session cookie, so a page on another origin of the same site (SameSite=Lax does not stop those)
# could change a signed-in person's account with a plain form. /api/v1 now authenticates by bearer token only.
class ApiV1SessionCookieTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @previous = ENV["BILLIE_PLATFORM_OAUTH"]
    @forgery = ActionController::Base.allow_forgery_protection
    # The switch is on in every test here, so what is asserted is the cookie rule itself and not the 404 gate.
    ENV["BILLIE_PLATFORM_OAUTH"] = "enabled"
    @user = create(:onboarded_user, email: "api-cookie@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    @team = @user.current_team
    @team.update!(name: "Original name")
    post "/users/sign_in", params: {user: {email: @user.email, password: PASSWORD}}
    get "/account/teams/#{@team.id}"
    assert_response :success, "the browser session is signed in"
    # As in Production: a request without the CSRF token is refused wherever CSRF is verified at all.
    ActionController::Base.allow_forgery_protection = true
  end

  teardown do
    ActionController::Base.allow_forgery_protection = @forgery
    @previous.nil? ? ENV.delete("BILLIE_PLATFORM_OAUTH") : ENV["BILLIE_PLATFORM_OAUTH"] = @previous
  end

  def cross_origin = {"Origin" => "https://other.example", "Sec-Fetch-Site" => "same-site"}

  test "the session cookie alone cannot read /api/v1" do
    get "/api/v1/teams"
    assert_response :unauthorized
    get "/api/v1/users/#{@user.id}"
    assert_response :unauthorized
  end

  test "a form post carrying only the session cookie cannot change anything through /api/v1" do
    patch "/api/v1/teams/#{@team.id}", params: {team: {name: "Changed by another site"}}, headers: cross_origin
    assert_response :unauthorized
    assert_equal "Original name", @team.reload.name

    application = create(:platform_application, team: @team)
    assert_no_difference [-> { Invitation.count }, -> { Membership.count }, -> { Platform::AccessToken.count }] do
      post "/api/v1/teams/#{@team.id}/invitations", headers: cross_origin,
        params: {invitation: {email: "attacker@example.com", membership_attributes: {role_ids: ["admin"]}}}
      assert_response :unauthorized
      # Would mint a never-expiring token for the team's API agent, an administrator of the team.
      post "/api/v1/platform/applications/#{application.id}/access_tokens", headers: cross_origin,
        params: {platform_access_token: {description: "Planted"}}
      assert_response :unauthorized
    end
    assert_difference -> { Team.count }, 0 do
      post "/api/v1/teams", params: {team: {name: "Planted team"}}, headers: cross_origin
      assert_response :unauthorized
    end
  end

  test "a bearer token still authenticates, with or without the cookie" do
    application = create(:platform_application, team: @team)
    token = Platform::AccessToken.create!(resource_owner_id: @user.id, application: application, token: SecureRandom.hex,
      scopes: "read write delete")
    patch "/api/v1/teams/#{@team.id}", params: {team: {name: "Changed by token"}}, headers: {"Authorization" => "Bearer #{token.token}"}
    assert_response :success
    assert_equal "Changed by token", @team.reload.name
    reset!
    get "/api/v1/teams", headers: {"Authorization" => "Bearer #{token.token}"}
    assert_response :success
  end

  test "the website pages still use the session cookie" do
    get "/account/teams/#{@team.id}"
    assert_response :success
  end
end
