require "test_helper"
require "support/community_support_helpers"

# Private beta (owner instruction 2026-12-05): BILLIE_PUBLIC_REGISTRATION=closed shuts every website
# self-registration path, server-side, while existing accounts, sign-in, invitations and provisioning keep working.
class PublicRegistrationClosedTest < ActionDispatch::IntegrationTest
  include CommunitySupportHelpers

  PASSWORD = "Gr33nCloud!Rain&2026"
  MAILTO = "mailto:yzhou63@chicagobooth.edu?subject=BillieWeather%20Trial%20Account%20Request"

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

  def closed(&block)
    with_env("BILLIE_PUBLIC_REGISTRATION" => "closed", &block)
  end

  def google_callback(uid: "google-new-subject", email: "new-google@example.com")
    OmniAuth.config.mock_auth[:google_oauth2] = OmniAuth::AuthHash.new(
      provider: "google_oauth2", uid: uid, info: {email: email},
      extra: {id_info: {sub: uid, email: email, email_verified: true}, raw_info: {sub: uid, email: email, email_verified: true}}
    )
    get user_google_oauth2_omniauth_callback_path
  end

  test "the flag is open unless set, and anything but open closes it" do
    with_env("BILLIE_PUBLIC_REGISTRATION" => nil) { assert PublicRegistration.open? }
    with_env("BILLIE_PUBLIC_REGISTRATION" => " Open ") { assert PublicRegistration.open? }
    %w[closed CLOSED close false 0].each do |value|
      with_env("BILLIE_PUBLIC_REGISTRATION" => value) { assert PublicRegistration.closed?, value }
    end
  end

  test "the Sign Up page shows the private beta notice, a locked disabled Sign Up button, the trial request and Sign In" do
    closed do
      get new_user_registration_path
      assert_response :success
      assert_equal "no-store", response.headers["Cache-Control"]
      assert_select "#registration-closed[data-registration=closed]"
      assert_select ".bw-auth-badge", "Private Beta"
      assert_select "h1#signup-title", "Public registration is temporarily closed"
      assert_select ".bw-auth-center", text: "BillieWeather is currently available by invitation only. To request a trial account, please contact yzhou63@chicagobooth.edu."
      assert_select "button.bw-button-locked[disabled][aria-disabled=true]", text: "Sign up" do
        assert_select "svg[aria-hidden=true]"
      end
      assert_select "a[data-request-trial][href=?]", MAILTO, text: "Request a Trial Account"
      assert_select ".bw-auth-switch a[href=?]", new_user_session_path, text: "Sign in"
      # Nothing on the page can register: no form fields, no Identity endpoint, no Google sign-up, no script.
      assert_select "#registration-closed form, #registration-closed input, #verified-registration, [data-identity], .bw-google-button, form[data-register]", 0
      assert_select "script[src*='billie-verified-registration']", 0
    end
  end

  test "every language renders the closed notice" do
    closed do
      {"es" => "Beta privada", "zh-CN" => "内测版", "zh-TW" => "封閉測試版", "ja" => "プライベートベータ", "ko" => "비공개 베타"}.each do |locale, badge|
        get new_user_registration_path(locale: locale)
        assert_response :success
        assert_select "html[lang=?]", locale
        assert_select ".bw-auth-badge", badge
        assert_select "a[data-request-trial][href=?]", MAILTO
        assert_includes response.body, "yzhou63@chicagobooth.edu"
        assert_no_match(/translation missing/i, response.body)
      end
    end
  end

  test "a direct Devise POST /users creates nothing" do
    closed do
      assert_no_difference ["User.count", "Team.count"] do
        post user_registration_path, params: {user: {email: "direct@example.com", nickname: "Rainy", usage_region: "US",
                                                     password: PASSWORD, password_confirmation: PASSWORD}}
      end
      assert_response :forbidden
      assert_select "#registration-closed"
      # A made-up invitation id does not reopen it.
      assert_no_difference "User.count" do
        post user_registration_path, params: {invitation_uuid: SecureRandom.uuid,
                                              user: {email: "direct@example.com", password: PASSWORD, password_confirmation: PASSWORD}}
      end
      assert_response :forbidden
      get new_user_registration_path(invitation_uuid: SecureRandom.uuid)
      assert_select "#registration-closed"
    end
  end

  test "Google sign-up is refused, and the completion step cannot be reached by posting to it" do
    closed do
      assert_no_difference ["User.count", "Team.count", "Membership.count"] do
        google_callback
        assert_redirected_to new_user_session_path
        post google_region_path, params: {user: {usage_region: "US", nickname: "Gigi"}}
      end
      assert_redirected_to new_user_session_path
    end
  end

  test "registration closed after the Google step started still refuses the completion step" do
    google_callback
    assert_redirected_to new_google_region_path
    closed do
      assert_no_difference "User.count" do
        post google_region_path, params: {user: {usage_region: "US", nickname: "Gigi"}}
      end
      assert_redirected_to new_user_session_path
    end
  end

  test "existing accounts still sign in with a password and with a linked Google identity" do
    user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, google_uid: "google-linked-subject")
    closed do
      post user_session_path, params: {user: {email: user.email, password: PASSWORD}}
      assert_response :redirect
      refute_match %r{/users/sign_in}, response.location
      delete destroy_user_session_path
      assert_no_difference "User.count" do
        google_callback(uid: "google-linked-subject", email: user.email)
      end
      assert_redirected_to finance_dashboard_path
    end
  end

  test "the address a team invitation was sent to can still register" do
    admin = create(:onboarded_user)
    issuer = admin.memberships.first
    mailbox = "invitee@example.com"
    invitation = create(:invitation, team: issuer.team, from_membership: issuer, email: mailbox,
      membership: Membership.new(team: issuer.team, user_email: mailbox))
    ENV["BILLIE_ADMIN_OWNER_IDS"] = admin.finance_owner_uid
    fields = {nickname: "Rainy", usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD}
    closed do
      get new_user_registration_path(invitation_uuid: invitation.uuid)
      assert_response :success
      assert_select "#registration-closed", 0
      assert_no_difference "User.count" do
        post user_registration_path, params: {invitation_uuid: invitation.uuid, user: fields.merge(email: "someone-else@example.com")}
      end
      assert_response :forbidden
      assert_difference "User.count", 1 do
        post user_registration_path, params: {invitation_uuid: invitation.uuid, user: fields.merge(email: mailbox)}
      end
    end
  end

  # The exact markers ops/release.sh `acceptance` requires (and forbids) on the live page, and its CSRF-backed probe:
  # with forgery protection on, as in Production, a direct POST /users carrying a valid token is refused by the
  # registration gate itself (403 + closed page), not merely by CSRF.
  test "the release acceptance markers and the CSRF-backed refusal hold on the real page" do
    original = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    closed do
      get new_user_registration_path
      assert_response :success
      ['id="registration-closed"', 'class="bw-auth-badge"', 'bw-button-locked" disabled aria-disabled="true"',
        'href="mailto:yzhou63@chicagobooth.edu?subject=BillieWeather%20Trial%20Account%20Request"', 'href="/users/sign_in"']
        .each { |marker| assert_includes response.body, marker }
      ["<form data-register", 'id="verified-registration"', "data-identity="].each { |marker| refute_includes response.body, marker }
      token = response.body[/<meta name="csrf-token" content="([^"]*)"/, 1]
      assert token.present?
      assert_no_difference "User.count" do
        post user_registration_path, params: {authenticity_token: token, user: {email: "release-gate@example.invalid"}}
      end
      assert_response :forbidden
      assert_includes response.body, 'id="registration-closed"'
    end
  ensure
    ActionController::Base.allow_forgery_protection = original
  end

  test "authorized account provisioning still creates a verified account while registration is closed" do
    require "rake"
    Rails.application.load_tasks unless Rake::Task.task_defined?("billie:accounts:provision")
    closed do
      assert PublicRegistration.closed?
      assert_difference "User.count", 1 do
        result = BillieOfficialAccounts.provision_account("trial.person@example.com", "Quiet-Harbor-62-Willow", verified: true)
        assert_equal "billie:accounts:provision", result[:provisioned_by]
      end
      post user_session_path, params: {user: {email: "trial.person@example.com", password: "Quiet-Harbor-62-Willow"}}
      refute_match %r{/users/sign_in}, response.location
    end
  end

  test "reopening is configuration only" do
    with_env("BILLIE_PUBLIC_REGISTRATION" => "open") do
      get new_user_registration_path
      assert_response :success
      assert_select "#registration-closed", 0
      assert_select "input[name='user[email]']"
    end
  end
end
