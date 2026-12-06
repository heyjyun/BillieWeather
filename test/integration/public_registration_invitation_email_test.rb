require "test_helper"
require "support/community_support_helpers"

# Private beta: with public registration closed, a team invitation lets only the address it was sent to
# create an account, over Google as well as over Devise sign-up.
class PublicRegistrationInvitationEmailTest < ActionDispatch::IntegrationTest
  include CommunitySupportHelpers

  setup do
    @google_environment = ENV.values_at("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET")
    ENV["GOOGLE_CLIENT_ID"] = "billie-test.apps.googleusercontent.com"
    ENV["GOOGLE_CLIENT_SECRET"] = "test-google-client-secret"
    @previous_test_mode = OmniAuth.config.test_mode
    @previous_mock_auth = OmniAuth.config.mock_auth.dup
    OmniAuth.config.test_mode = true
  end

  teardown do
    OmniAuth.config.test_mode = @previous_test_mode
    OmniAuth.config.mock_auth = @previous_mock_auth
    %w[GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET].zip(@google_environment).each do |name, value|
      value.nil? ? ENV.delete(name) : ENV[name] = value
    end
  end

  def google_callback(email)
    OmniAuth.config.mock_auth[:google_oauth2] = OmniAuth::AuthHash.new(
      provider: "google_oauth2", uid: "g-#{email}", info: {email: email},
      extra: {id_info: {sub: "g-#{email}", email: email, email_verified: true}, raw_info: {sub: "g-#{email}", email: email, email_verified: true}}
    )
    get user_google_oauth2_omniauth_callback_path
  end

  def invitation_for(mailbox)
    issuer = create(:onboarded_user).memberships.first
    create(:invitation, team: issuer.team, from_membership: issuer, email: mailbox,
      membership: Membership.new(team: issuer.team, user_email: mailbox))
  end

  test "allowed? ties an invitation to its own address while closed" do
    invitation = invitation_for("invitee@example.com")
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      assert PublicRegistration.allowed?(invitation_uuid: invitation.uuid)
      assert PublicRegistration.allowed?(invitation_uuid: invitation.uuid, email: " Invitee@Example.com ")
      assert_not PublicRegistration.allowed?(invitation_uuid: invitation.uuid, email: "other@example.com")
      assert_not PublicRegistration.allowed?(invitation_uuid: "nope", email: "invitee@example.com")
      assert_not PublicRegistration.allowed?
    end
    assert PublicRegistration.allowed?(email: "anyone@example.com") # open
  end

  test "a Google identity other than the invited address cannot sign up with an invitation link" do
    invitation = invitation_for("invitee@example.com")
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      get new_user_registration_path(invitation_uuid: invitation.uuid)
      assert_no_difference "User.count" do
        google_callback("stranger@example.com")
      end
      assert_redirected_to new_user_session_path
    end
  end

  test "the invited address can start a Google sign-up with the invitation" do
    invitation = invitation_for("invitee@example.com")
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      get new_user_registration_path(invitation_uuid: invitation.uuid)
      google_callback("invitee@example.com")
      assert_redirected_to new_google_region_path
    end
  end
end
