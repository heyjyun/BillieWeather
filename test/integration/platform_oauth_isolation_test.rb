require "test_helper"

# PWA-184, owner decision O1: the whole Bullet Train platform surface (every Doorkeeper endpoint, /api/v1, its
# OpenAPI document, and the pages that provision applications and tokens) answers 404 unless
# BILLIE_PLATFORM_OAUTH=enabled. Rows are kept, so tokens issued earlier are inert, not deleted.
class PlatformOAuthIsolationTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @previous = ENV["BILLIE_PLATFORM_OAUTH"]
    ENV.delete("BILLIE_PLATFORM_OAUTH")
    @user = create(:onboarded_user, email: "oauth-isolation@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    @team = @user.current_team
    @application = create(:platform_application, team: @team)
    # What a person or an OAuth exchange obtained before the gate existed: a live token for their own account.
    @token = Platform::AccessToken.create!(resource_owner_id: @user.id, application: @application,
      token: SecureRandom.hex, scopes: "read write delete")
  end

  teardown { @previous.nil? ? ENV.delete("BILLIE_PLATFORM_OAUTH") : ENV["BILLIE_PLATFORM_OAUTH"] = @previous }

  def enable! = ENV["BILLIE_PLATFORM_OAUTH"] = "enabled"

  def bearer = {"Authorization" => "Bearer #{@token.token}"}

  def client = {client_id: @application.uid, client_secret: @application.secret}

  def sign_in_by_form
    post "/users/sign_in", params: {user: {email: @user.email, password: PASSWORD}}
  end

  test "no grant type gets a token at /oauth/token by default" do
    assert_no_difference -> { Platform::AccessToken.count } do
      %w[client_credentials password refresh_token authorization_code].each do |grant|
        post "/oauth/token", params: client.merge(grant_type: grant, username: @user.email, password: PASSWORD,
          refresh_token: "x", code: "x")
        assert_response :not_found, grant
      end
    end
  end

  test "revocation, introspection and token info answer 404 by default and change nothing" do
    post "/oauth/revoke", params: client.merge(token: @token.token)
    assert_response :not_found
    assert_nil @token.reload.revoked_at
    post "/oauth/introspect", params: client.merge(token: @token.token)
    assert_response :not_found
    get "/oauth/token/info", headers: bearer
    assert_response :not_found
  end

  test "Doorkeeper's application pages answer 404 by default, signed in or not" do
    paths = ["/oauth/applications", "/oauth/applications/new", "/oauth/applications/#{@application.id}", "/oauth/authorized_applications"]
    paths.each { |path| (get path) && assert_response(:not_found, path) }
    sign_in_by_form
    paths.each { |path| (get path) && assert_response(:not_found, path) }
    assert_no_difference -> { Platform::Application.count } do
      post "/oauth/applications", params: {doorkeeper_application: {name: "x", redirect_uri: "https://attacker.example/cb"}}
      assert_response :not_found
      delete "/oauth/authorized_applications/#{@application.id}"
      assert_response :not_found
    end
  end

  test "a live token issued earlier does not open /api/v1 by default, as a header or as a parameter" do
    get "/api/v1/teams", headers: bearer
    assert_response :not_found
    get "/api/v1/teams", params: {access_token: @token.token}
    assert_response :not_found
    get "/api/v1/users/#{@user.id}", headers: bearer
    assert_response :not_found
    patch "/api/v1/teams/#{@team.id}", params: {team: {name: "Renamed by token"}}, headers: bearer
    assert_response :not_found
    assert_not_equal "Renamed by token", @team.reload.name
    assert_no_difference -> { Platform::AccessToken.count } do
      post "/api/v1/platform/applications/#{@application.id}/access_tokens", headers: bearer,
        params: {platform_access_token: {description: "minted"}}
      assert_response :not_found
    end
    assert_nil @token.reload.last_used_at
    assert_nil @token.revoked_at, "isolated, not revoked: the row is untouched"
  end

  test "the OpenAPI document answers 404 by default" do
    get "/api/v1/openapi.yaml"
    assert_response :not_found
  end

  test "the pages that provision applications and tokens answer 404 by default" do
    sign_in_by_form
    get "/account/teams/#{@team.id}/platform/applications"
    assert_response :not_found
    get "/account/teams/#{@team.id}/platform/applications/new"
    assert_response :not_found
    assert_no_difference [-> { Platform::Application.count }, -> { Platform::AccessToken.count }, -> { User.count }] do
      post "/account/teams/#{@team.id}/platform/applications", params: {platform_application: {name: "Provisioned"}}
      assert_response :not_found
      post "/account/platform/applications/#{@application.id}/access_tokens", params: {platform_access_token: {description: "minted"}}
      assert_response :not_found
    end
    get "/account/platform/applications/#{@application.id}"
    assert_response :not_found
    get "/account/platform/applications/#{@application.id}/access_tokens"
    assert_response :not_found
    get "/testing/provision", params: {key: "anything"}
    assert_response :not_found
  end

  test "the account menu offers no API entry by default and offers it when enabled" do
    sign_in_by_form
    get "/account/teams/#{@team.id}"
    assert_response :success
    assert_no_match %r{/platform/applications}, response.body
    enable!
    get "/account/teams/#{@team.id}"
    assert_response :success
    assert_match %r{/account/teams/[^/"]+/platform/applications"}, response.body
  end

  test "when enabled the token endpoints work again" do
    enable!
    post "/oauth/introspect", params: client.merge(token: @token.token)
    assert_response :success
    assert_equal true, response.parsed_body["active"]
    get "/oauth/token/info", headers: bearer
    assert_response :success
    assert_equal @user.id, response.parsed_body["resource_owner_id"]
    post "/oauth/token", params: client.merge(grant_type: "password", username: @user.email, password: PASSWORD)
    assert_response :bad_request
    assert_equal "unsupported_grant_type", response.parsed_body["error"]
    post "/oauth/revoke", params: client.merge(token: @token.token)
    assert_response :success
    assert_not_nil @token.reload.revoked_at
  end

  test "when enabled a live token opens /api/v1 again and a revoked one does not" do
    enable!
    get "/api/v1/teams", headers: bearer
    assert_response :success
    assert_equal [@team.id], response.parsed_body.map { |team| team["id"] }
    assert_not_nil @token.reload.last_used_at
    get "/api/v1/openapi.yaml"
    assert_response :success
    @token.update!(revoked_at: Time.current)
    get "/api/v1/teams", headers: bearer
    assert_response :unauthorized
  end

  test "when enabled the provisioning pages work again" do
    enable!
    sign_in_by_form
    get "/account/teams/#{@team.id}/platform/applications"
    assert_response :success
    assert_difference -> { Platform::Application.count }, 1 do
      post "/account/teams/#{@team.id}/platform/applications", params: {platform_application: {name: "Provisioned"}}
    end
    assert_response :redirect
  end

  # The finance data and the apps' API are first-party only: they authenticate with UserSession (apps) or the
  # Devise session (website), never with a Doorkeeper token, whatever the switch says.
  test "even when enabled a platform token opens neither the apps' API nor the website's finance pages" do
    enable!
    ["/api/client/v1/account", "/api/client/v1/finance", "/api/client/v1/finance/statements"].each do |path|
      get path, headers: bearer
      assert_response :unauthorized, path
      get path, params: {access_token: @token.token}
      assert_response :unauthorized, path
    end
    get "/app", headers: bearer
    assert_response :redirect
    assert_match %r{/users/sign_in}, response.headers["Location"].to_s
    get "/app/statements", params: {access_token: @token.token}
    assert_response :redirect
    assert_match %r{/users/sign_in}, response.headers["Location"].to_s
  end

  test "when enabled Doorkeeper's own application pages stay forbidden: no administrator is configured for them" do
    enable!
    sign_in_by_form
    get "/oauth/applications"
    assert_response :forbidden
  end
end
