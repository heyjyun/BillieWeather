require "test_helper"
require "support/community_support_helpers"

# Private beta: with public registration closed, a team invitation lets only the address it was sent to
# create an account, over Google as well as over Devise sign-up.
class PublicRegistrationInvitationEmailTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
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
    ENV.delete("BILLIE_ADMIN_OWNER_IDS")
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

  # Issued by an administrator unless admin: false (while closed only administrator invitations admit new accounts).
  def invitation_for(mailbox, admin: true, created_at: nil)
    inviter = create(:onboarded_user)
    ENV["BILLIE_ADMIN_OWNER_IDS"] = inviter.finance_owner_uid if admin
    issuer = inviter.memberships.first
    create(:invitation, uuid: SecureRandom.hex, team: issuer.team, from_membership: issuer, email: mailbox,
      membership: Membership.new(team: issuer.team, user_email: mailbox)).tap { |invitation| invitation.update_column(:created_at, created_at) if created_at }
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

  test "while closed only an unexpired, unaccepted, administrator-issued invitation admits a new account" do
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      assert_not PublicRegistration.allowed?(invitation_uuid: invitation_for("trial@example.com", admin: false).uuid, email: "trial@example.com")
      assert PublicRegistration.allowed?(invitation_uuid: invitation_for("fresh@example.com").uuid, email: "fresh@example.com")
      almost = invitation_for("edge@example.com", created_at: 13.days.ago)
      assert PublicRegistration.allowed?(invitation_uuid: almost.uuid, email: "edge@example.com")
      stale = invitation_for("old@example.com", created_at: 15.days.ago)
      assert_not PublicRegistration.allowed?(invitation_uuid: stale.uuid, email: "old@example.com")
    end
  end

  test "an invitation from a non-administrator cannot register over Devise or Google while closed" do
    invitation = invitation_for("trial@example.com", admin: false)
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      get new_user_registration_path(invitation_uuid: invitation.uuid)
      assert_select "#registration-closed"
      assert_no_difference "User.count" do
        post user_registration_path, params: {invitation_uuid: invitation.uuid, user: {email: "trial@example.com", nickname: "T", usage_region: "US",
                                                                                       password: "Gr33nCloud!Rain&2026", password_confirmation: "Gr33nCloud!Rain&2026"}}
        google_callback("trial@example.com")
      end
      assert_redirected_to new_user_session_path
    end
  end

  test "an accepted or destroyed invitation can no longer be used to sign up, and the same invitation still works for an existing account" do
    invitation = invitation_for("invitee@example.com")
    uuid = invitation.uuid
    existing = create(:onboarded_user, email: "invitee@example.com")
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      assert PublicRegistration.allowed?(invitation_uuid: uuid, email: "invitee@example.com")
      invitation.accept_for(existing)
      assert_nil Invitation.find_by(uuid: uuid)
      assert_not PublicRegistration.allowed?(invitation_uuid: uuid, email: "invitee@example.com")
      assert existing.reload.teams.include?(invitation.team)

      deleted = invitation_for("gone@example.com")
      deleted.destroy
      assert_not PublicRegistration.allowed?(invitation_uuid: deleted.uuid, email: "gone@example.com")
    end
  end

  test "a non-administrator invitation to an existing account is still accepted while closed" do
    invitation = invitation_for("colleague@example.com", admin: false)
    colleague = create(:onboarded_user, email: "colleague@example.com")
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      sign_in colleague
      assert_difference -> { Membership.where(user: colleague).count }, 1 do
        post accept_account_invitation_path(invitation.uuid)
      end
      assert_nil Invitation.find_by(id: invitation.id)
    end
  end

  test "when open, an invitation from anyone keeps working as before" do
    invitation = invitation_for("x@example.com", admin: false, created_at: 30.days.ago)
    with_env("BILLIE_PUBLIC_REGISTRATION" => "open") { assert PublicRegistration.allowed?(invitation_uuid: invitation.uuid, email: "x@example.com") }
  end

  test "an invitation created through the API by a non-administrator cannot admit a new account while closed" do
    inviter = create(:onboarded_user)
    issuer = inviter.memberships.first
    invitation = Invitation.create!(team: issuer.team, from_membership: issuer, email: "api@example.com",
      membership: Membership.new(team: issuer.team, user_email: "api@example.com"))
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      assert_not PublicRegistration.allowed?(invitation_uuid: invitation.uuid, email: "api@example.com")
    end
  end

  test "creating an invitation while mail is suspended says nothing was sent, saves it, and never raises" do
    inviter = create(:onboarded_user, usage_region: "US")
    sign_in inviter
    with_env("BILLIE_MAIL_DELIVERY" => "suspended", "BILLIE_PUBLIC_REGISTRATION" => "closed") do
      assert_difference "Invitation.count", 1 do
        post account_team_invitations_path(inviter.current_team),
          params: {invitation: {email: "new.person@example.com", membership_attributes: {role_ids: [Role.default.id]}}}
      end
      assert_equal I18n.t("billie.invitation_notices.needs_trial_account"), flash[:notice]
      assert_not_includes flash[:notice], Invitation.last.uuid
    end
    existing = create(:onboarded_user, email: "colleague2@example.com")
    with_env("BILLIE_MAIL_DELIVERY" => "suspended", "BILLIE_PUBLIC_REGISTRATION" => "closed") do
      post account_team_invitations_path(inviter.current_team),
        params: {invitation: {email: existing.email, membership_attributes: {role_ids: [Role.default.id]}}}
      assert_equal I18n.t("billie.invitation_notices.mail_unavailable"), flash[:notice]
    end
  end

  test "a failing mail delivery cannot break invitation creation" do
    invitation = invitation_for("mailfail@example.com")
    with_env("BILLIE_MAIL_DELIVERY" => nil) do
      UserMailer.stub(:invited, ->(_uuid) { raise "postmark refused" }) { assert_nil invitation.send_invitation_email }
    end
  end

  test "invitation_link prints a link only for an unexpired administrator invitation" do
    require "rake"
    Rails.application.load_tasks unless Rake::Task.task_defined?("billie:accounts:invitation_link")
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed") do
      invitation_for("trial@example.com", admin: false)
      assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.invitation_link("trial@example.com", base_url: "https://x.test") }
      good = invitation_for("fresh@example.com")
      result = BillieOfficialAccounts.invitation_link("Fresh@Example.com", base_url: "https://x.test/")
      assert_equal "https://x.test/users/sign_up?invitation_uuid=#{good.uuid}", result[:url]
    end
  end
end
