require "test_helper"

# Verification lead vl2: adversarial cases for edf50896 (platform OAuth gate, /api/v1 bearer only) and phase-1 VL-1
# (a revoked or expired token kept working on /api/v1). Copy to test/vl2/ in an export of edf50896 or later.
class Vl2ApiV1TokenTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @previous = ENV["BILLIE_PLATFORM_OAUTH"]
    ENV["BILLIE_PLATFORM_OAUTH"] = "enabled"
    @user = create(:onboarded_user, email: "vl2-api@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    @team = @user.current_team
    @application = create(:platform_application, team: @team)
  end

  teardown { @previous.nil? ? ENV.delete("BILLIE_PLATFORM_OAUTH") : ENV["BILLIE_PLATFORM_OAUTH"] = @previous }

  def token_for(user, **attrs)
    Platform::AccessToken.create!({resource_owner_id: user.id, application: @application, token: SecureRandom.hex,
      scopes: "read write delete"}.merge(attrs))
  end

  def bearer(token) = {"Authorization" => "Bearer #{token.token}"}

  test "control: a live token reads /api/v1" do
    get "/api/v1/teams", headers: bearer(token_for(@user))
    assert_response :success
  end

  test "a revoked token is refused and is not stamped as used" do
    token = token_for(@user)
    token.update!(revoked_at: 1.minute.ago)
    get "/api/v1/teams", headers: bearer(token)
    assert_response :unauthorized
    assert_nil token.reload.last_used_at
  end

  test "an expired token is refused" do
    token = token_for(@user, expires_in: 60)
    token.update_columns(created_at: 2.hours.ago)
    get "/api/v1/teams", headers: bearer(token)
    assert_response :unauthorized
  end

  test "a token whose account is locked or deleted is refused" do
    token = token_for(@user)
    if @user.respond_to?(:lock_access!)
      @user.lock_access!(send_instructions: false)
      get "/api/v1/teams", headers: bearer(token)
      assert_response :unauthorized
      @user.unlock_access!
    end
    other = create(:onboarded_user, email: "vl2-gone@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    orphan = token_for(other)
    other_id = other.id
    orphan.update_columns(resource_owner_id: User.maximum(:id).to_i + 1000)
    get "/api/v1/teams", headers: bearer(orphan)
    assert_response :unauthorized
    assert User.exists?(other_id)
  end

  test "a token passed as a query parameter after revocation is refused" do
    token = token_for(@user)
    token.update!(revoked_at: Time.current)
    get "/api/v1/teams", params: {access_token: token.token}
    assert_response :unauthorized
  end

  test "another account's team is not reachable with my live token" do
    other = create(:onboarded_user, email: "vl2-other@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    get "/api/v1/teams/#{other.current_team.id}", headers: bearer(token_for(@user))
    assert_includes [403, 404], response.status
  end

  test "the switch is exact: other spellings keep the surface closed" do
    token = token_for(@user)
    %w[ENABLED true 1 yes enabled\  on].each do |value|
      ENV["BILLIE_PLATFORM_OAUTH"] = value
      get "/api/v1/teams", headers: bearer(token)
      assert_response :not_found, value
    end
  end
end
