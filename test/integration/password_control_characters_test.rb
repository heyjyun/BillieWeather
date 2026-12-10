require "test_helper"

# NUL / control bytes / overlong / non-string passwords on every Rails password path are refused with a 4xx, never a
# 500 (verification lead VL2-5, nightly row 18; adopted from patches/vl2/b/vl2b_nul_password_paths_test.rb).
class PasswordControlCharactersTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  PASSWORD = "a-long-test-password-1"
  NUL = "a-long-test\0password-1"

  setup do
    @user = create(:onboarded_user, email: "vl2b@example.com", password: PASSWORD, password_confirmation: PASSWORD)
  end

  test "app API: control bytes, overlong, non-string passwords are 401, never 500" do
    ["\x01\x02\x7f", "\u0000", "x" * 200_000, "é" * 80].each do |pw|
      post "/api/client/v1/session", params: {email: @user.email, password: pw}, as: :json
      assert_equal 401, response.status, pw[0, 8].inspect
    end
    [["a"], {"a" => "b"}, 12345, true].each do |pw|
      post "/api/client/v1/session", params: {email: @user.email, password: pw}, as: :json
      assert_includes [400, 401, 422], response.status, pw.inspect
    end
  end

  test "website: nested and overlong passwords" do
    post "/users/sign_in", params: {user: {email: @user.email, password: {"a" => "\0"}}}
    assert_operator response.status, :<, 500
    post "/users/sign_in", params: {user: {email: @user.email, password: "y" * 100_000}}
    assert_operator response.status, :<, 500
  end

  test "settings password change with a NUL new password is not a 500" do
    sign_in @user
    patch "/app/settings/password", params: {user: {current_password: PASSWORD, password: NUL, password_confirmation: NUL}}
    assert_operator response.status, :<, 500, "status #{response.status}"
    assert @user.reload.valid_password?(PASSWORD), "old password still valid"
  end

  test "settings password change with a NUL current password is not a 500" do
    sign_in @user
    patch "/app/settings/password", params: {user: {current_password: NUL, password: "another-long-pass-9", password_confirmation: "another-long-pass-9"}}
    assert_operator response.status, :<, 500, "status #{response.status}"
  end

  test "password reset with a NUL new password is not a 500" do
    raw = @user.send(:set_reset_password_token)
    put "/users/password", params: {user: {reset_password_token: raw, password: NUL, password_confirmation: NUL}}
    assert_operator response.status, :<, 500, "status #{response.status}"
  end

  test "account deletion with a NUL password is not a 500" do

    sign_in @user
    delete "/users", params: {user: {current_password: NUL, confirm_email: @user.email}}
    assert_operator response.status, :<, 500, "status #{response.status}"
    assert User.exists?(@user.id)
  end

  test "model: assigning a NUL password" do
    @user.password = NUL
    @user.password_confirmation = NUL
    assert_not @user.save, "a NUL password must not be stored"
  rescue ArgumentError => e
    flunk "User#password= raised #{e.class}: #{e.message}"
  end
end
