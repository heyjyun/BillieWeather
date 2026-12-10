require "test_helper"
require "support/billie_method_stub"

# Sign-in answers that must not reveal whether an address has an account, must not crash on a password bcrypt
# cannot hash, and "sign out everywhere" that also ends the account's other bearer credentials.
class SignInHardeningTest < ActionDispatch::IntegrationTest
  include BillieMethodStub

  PASSWORD = "a-long-test-password-1"
  NUL_PASSWORD = "a-long-test\0password-1"

  setup do
    @user = create(:onboarded_user, email: "hardening@example.com", password: PASSWORD, password_confirmation: PASSWORD)
  end

  def app_sign_in(email, password)
    post "/api/client/v1/session", params: {email: email, password: password}, as: :json
  end

  test "the app sign-in compares a password for an unknown address as well" do
    calls = 0
    stub_method(Devise::Encryptor, :compare, ->(*) {
      calls += 1
      false
    }) do
      app_sign_in("nobody-here@example.com", "some-password")
      assert_response :unauthorized
      assert_equal "invalid_credentials", response.parsed_body["error"]
      assert_equal 1, calls, "an unknown address costs one bcrypt comparison"
      app_sign_in(@user.email, "wrong-password")
      assert_equal 2, calls, "a known address costs one too"
    end
    assert_equal "invalid_credentials", response.parsed_body["error"]
  end

  test "a password with a NUL byte is an ordinary wrong password in the app API" do
    [@user.email, "nobody-here@example.com"].each do |email|
      app_sign_in(email, NUL_PASSWORD)
      assert_response :unauthorized
      assert_equal "invalid_credentials", response.parsed_body["error"]
    end
    assert_not @user.valid_password?(NUL_PASSWORD)
  end

  test "a password with a NUL byte is an ordinary wrong password on the website" do
    post "/users/sign_in", params: {user: {email: "nobody-here@example.com", password: "wrong-password"}}
    unknown = [response.status, flash[:alert]]

    [@user.email, "nobody-here@example.com"].each do |email|
      post "/users/sign_in", params: {user: {email: email, password: NUL_PASSWORD}}
      assert_equal unknown, [response.status, flash[:alert]]
    end
    assert_equal 0, UserSession.where(user: @user).count
    assert_equal 3, LoginEvent.where(status: "failure").count, "each refused attempt is in Login History"
  end

  test "the website gives the same answer for an unknown address and a wrong password" do
    post "/users/sign_in", params: {user: {email: "nobody-here@example.com", password: "wrong-password"}}
    unknown = [response.status, flash[:alert]]
    post "/users/sign_in", params: {user: {email: @user.email, password: "wrong-password"}}
    assert_equal unknown, [response.status, flash[:alert]]
    assert unknown.last.present?
  end

  test "password reset gives the same answer for an unknown address and a real one" do
    post "/users/password", params: {user: {email: "nobody-here@example.com"}}
    unknown = [response.status, response.location, flash[:notice], flash[:alert]]
    post "/users/password", params: {user: {email: @user.email}}
    assert_equal unknown, [response.status, response.location, flash[:notice], flash[:alert]]
    assert_includes unknown[2].to_s, "If your email address exists"
    assert @user.reload.reset_password_token.present?, "the real account still gets its link"
  end

  test "signing out other sessions and changing the password revoke capture and OAuth tokens" do
    %w[signed_out_elsewhere password_changed].each do |reason|
      capture, _token = Finance::CaptureToken.issue!(user: @user, name: "Shortcut")
      oauth = create(:platform_access_token, resource_owner_id: @user.id)
      others_capture, _ = Finance::CaptureToken.issue!(user: create(:onboarded_user), name: "Other")

      UserSession.revoke_all!(@user, reason: reason)

      assert capture.reload.revoked_at.present?, reason
      assert oauth.reload.revoked?, reason
      assert Platform::AccessToken.exists?(oauth.id), "revoked, not deleted"
      assert_nil others_capture.reload.revoked_at, "another account's token is untouched"
    end
  end

  test "a password change through the model revokes the capture tokens" do
    capture, _token = Finance::CaptureToken.issue!(user: @user, name: "Shortcut")
    @user.update!(password: "another-long-password-2", password_confirmation: "another-long-password-2")
    assert capture.reload.revoked_at.present?
  end
end
