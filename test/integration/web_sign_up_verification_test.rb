require "test_helper"
require "support/community_support_helpers"

# Production website sign-up would create an account without proving the mailbox (no :confirmable), so it
# is closed there; the app registers through the Identity service, which requires an emailed code.
class WebSignUpVerificationTest < ActionDispatch::IntegrationTest
  include CommunitySupportHelpers

  PASSWORD = "Gr33nCloud!Rain&2026"

  def with_production_rules
    original = RegistrationsController.method(:web_sign_up_open?)
    RegistrationsController.define_singleton_method(:web_sign_up_open?) { |*| false }
    yield
  ensure
    RegistrationsController.define_singleton_method(:web_sign_up_open?, original)
  end

  test "production closes the unverified website sign-up form and its submission" do
    with_production_rules do
      get new_user_registration_path
      assert_redirected_to new_user_session_path
      assert_no_difference "User.count" do
        post user_registration_path, params: {user: {email: "unverified-web@example.com", nickname: "Rainy", usage_region: "US",
                                                     password: PASSWORD, password_confirmation: PASSWORD}}
      end
      assert_redirected_to new_user_session_path
      assert_response :see_other
    end
  end

  test "approved production form delegates to Identity but Devise never creates an ordinary account" do
    with_production_rules do
      with_env("BILLIE_DB_ENV" => "production", "BASE_URL" => "https://billieweather.com",
        "BILLIE_WEB_POLICY_VERSION" => "a" * 64) do
        get new_user_registration_path
        assert_response :success
        assert_select "#verified-registration[data-policy-version=?]", "a" * 64
        assert_select "input[name='accepted_policy_version'][required]"
        assert_select "form[data-verify-code-form] input[autocomplete='one-time-code']"
        assert_no_difference "User.count" do
          post user_registration_path, params: {user: {email: "pending@example.com", password: PASSWORD}}
        end
        assert_redirected_to new_user_session_path
      end
    end
  end

  test "production requires a current invitation addressed to the registering mailbox" do
    issuer = create(:onboarded_user).memberships.first
    mailbox = "invitee@example.com"
    invitation = create(:invitation, team: issuer.team, from_membership: issuer, email: mailbox,
      membership: Membership.new(team: issuer.team, user_email: mailbox))
    fields = {nickname: "Rainy", usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD}
    with_production_rules do
      assert_no_difference "User.count" do
        post user_registration_path, params: {invitation_uuid: SecureRandom.hex, user: fields.merge(email: mailbox)}
        assert_redirected_to new_user_session_path
        post user_registration_path, params: {invitation_uuid: invitation.uuid, user: fields.merge(email: "different@example.com")}
        assert_redirected_to new_user_session_path
      end
      assert_difference "User.count", 1 do
        post user_registration_path, params: {invitation_uuid: invitation.uuid, user: fields.merge(email: mailbox.upcase)}
      end
    end
  end

  test "only production closes it" do
    assert RegistrationsController.web_sign_up_open?("development")
    assert RegistrationsController.web_sign_up_open?("test")
    assert_not RegistrationsController.web_sign_up_open?("production")
  end
end
