require "test_helper"

# Developer Access needs a listed owner id AND two-factor sign-in that the server enforces. Owner-chosen
# passwords for official accounts may be predictable, so a password alone must never open developer tools.
class TwoFactorEnforcementTest < ActionDispatch::IntegrationTest
  def with_developers(*users)
    previous = ENV["BILLIE_ADMIN_OWNER_IDS"]
    ENV["BILLIE_ADMIN_OWNER_IDS"] = users.map(&:finance_owner_uid).join(",")
    yield
  ensure
    ENV["BILLIE_ADMIN_OWNER_IDS"] = previous
  end

  def sign_in_json(user, password:, otp: nil)
    post "/api/client/v1/session", params: {email: user.email, password: password, otp_attempt: otp}.compact, as: :json
    response.parsed_body
  end

  test "a listed owner id without two-factor is not a developer" do
    user = FactoryBot.create(:user)
    with_developers(user) { assert_not user.developer? }
  end

  test "a listed owner id with two-factor required is a developer, and loses it when two-factor is turned off" do
    user = FactoryBot.create(:two_factor_user)
    with_developers(user) do
      assert user.developer?
      user.update!(otp_required_for_login: false)
      assert_not user.reload.developer?
    end
  end

  test "two-factor without being listed grants nothing" do
    assert_not FactoryBot.create(:two_factor_user).developer?
  end

  test "an official address is not a developer by its name" do
    user = FactoryBot.create(:two_factor_user, email: "admin@billieweather.com")
    assert_not user.developer?
  end

  test "an account with two-factor required cannot sign in to the app with its password alone" do
    user = FactoryBot.create(:two_factor_user, password: "Predictable-71!", password_confirmation: "Predictable-71!")
    assert_equal "otp_required", sign_in_json(user, password: "Predictable-71!")["error"]
    assert_response :unauthorized
    assert_equal "invalid_otp", sign_in_json(user, password: "Predictable-71!", otp: "000000")["error"]
    body = sign_in_json(user, password: "Predictable-71!", otp: user.otp.now)
    assert_response :created
    assert body["token"].present?
  end
end
