require "test_helper"
require "support/community_support_helpers"

# Website sign-up goes through the Identity service with one-click email verification (IdentitySignUp);
# Devise never creates an ordinary account from the public form in Production.
class WebSignUpVerificationTest < ActionDispatch::IntegrationTest
  include CommunitySupportHelpers

  PASSWORD = "Gr33nCloud!Rain&2026"
  POLICY = "a" * 64

  def with_production_rules
    original = RegistrationsController.method(:web_sign_up_open?)
    RegistrationsController.define_singleton_method(:web_sign_up_open?) { |*| false }
    yield
  ensure
    RegistrationsController.define_singleton_method(:web_sign_up_open?, original)
  end

  def with_identity_sign_up(&block)
    original = IdentitySignUp.method(:available?)
    IdentitySignUp.define_singleton_method(:available?) { |*| true }
    block.call
  ensure
    IdentitySignUp.define_singleton_method(:available?, original)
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

  test "the official production site shows the Identity sign-up and Devise still never creates an account" do
    with_production_rules do
      with_env("BILLIE_DB_ENV" => "production", "BASE_URL" => "https://billieweather.com", "BILLIE_WEB_POLICY_VERSION" => POLICY) do
        assert IdentitySignUp.available?("production")
        with_identity_sign_up { get new_user_registration_path }
        assert_response :success
        assert_select "#verified-registration[data-policy-version=?]", POLICY
        assert_no_difference "User.count" do
          post user_registration_path, params: {user: {email: "pending@example.com", password: PASSWORD}}
        end
        assert_redirected_to new_user_session_path
      end
    end
  end

  test "the sign-up page asks only for an email and a password" do
    with_identity_sign_up do
      get new_user_registration_path
      assert_response :success
      assert_select "title", text: /Create your account/
      assert_select "#verified-registration[data-identity=?]", "http://localhost:8100"
      assert_select "[data-state=form] h1", "Create your account"
      assert_select ".bw-auth-subtitle", "A clearer picture of your financial future."
      assert_select "form[data-register] input", 2
      assert_select "input#signup-email[type=email][autocomplete=email][placeholder=?]", "you@example.com"
      assert_select "input#signup-password[type=password][autocomplete=new-password][placeholder=?]", "Create a password"
      assert_select "label[for=signup-email]", "Email address"
      assert_select "button[data-password-toggle][aria-controls=signup-password][aria-pressed=false][aria-label=?]", "Show password"
      assert_select "button[data-submit]", "Create account"
      assert_select ".bw-auth-legal a[href='/terms']", "Terms of Service"
      assert_select ".bw-auth-legal a[href='/privacy']", "Privacy Policy"
      assert_select ".bw-auth-switch a[href=?]", new_user_session_path, text: "Sign in"
      # No confirmation, nickname, region, typed code or unavailable sign-in method.
      assert_select "input[name*=confirmation], input[name*=nickname], select, input[autocomplete=one-time-code]", 0
      assert_select ".bw-google-form, [data-google-sign-in]", 0
      # Check your email
      assert_select "[data-state=sent][hidden] h1", "Check your email"
      assert_select "[data-state=sent] .bw-auth-icon-accent svg"
      assert_select "[data-state=sent] button.bw-button-outline[data-resend]", "Resend email"
      assert_select "[data-state=sent] [data-change-email]", "Change email"
      assert_select "[data-state=sent] a[href=?]", new_user_session_path, text: "Back to sign in"
      assert_select "[data-state=sent] .bw-auth-hint", "Can't find the email? Check your spam or junk folder."
      assert_select "[data-state=done][hidden] h1", "You're all set!"
      assert_select "[data-state=done] button[data-get-started]", "Get started"
      # Sign-in after verification posts to Devise with the CSRF token; no password is rendered.
      # (CSRF tokens are off in tests; Devise's sessions#create verifies them in development and production.)
      assert_select "form[data-sign-in-form][action=?][method=post]", user_session_path
      assert_select "form[data-sign-in-form] input[name='user[password]'][value='']"
      messages = JSON.parse(css_select("#verified-registration").first["data-messages"])
      assert_equal "Use at least 8 characters.", messages.dig("errors", "password_too_short")
      assert_equal "Resend email ({seconds}s)", messages["resend_in"]
    end
  end

  test "every language renders the sign-up page with its own copy" do
    with_identity_sign_up do
      {"zh-CN" => "创建你的账户", "zh-TW" => "建立你的帳戶", "ja" => "アカウントを作成", "ko" => "계정 만들기", "es" => "Crea tu cuenta"}.each do |locale, title|
        get new_user_registration_path(locale: locale)
        assert_response :success
        assert_select "html[lang=?]", locale
        assert_select "[data-state=form] h1", title
        assert_no_match(/translation missing/i, response.body)
      end
    end
  end

  test "an invitation still uses the Devise form" do
    with_identity_sign_up do
      get new_user_registration_path(invitation_uuid: SecureRandom.uuid)
      assert_select "#verified-registration", 0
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

  test "only production closes the Devise form" do
    assert RegistrationsController.web_sign_up_open?("development")
    assert RegistrationsController.web_sign_up_open?("test")
    assert_not RegistrationsController.web_sign_up_open?("production")
  end

  test "Identity sign-up is shown on the official production site, in development, and never in test by default" do
    with_env("BILLIE_WEB_SIGN_UP" => nil) { assert_not IdentitySignUp.available?("test") }
    with_env("BILLIE_WEB_SIGN_UP" => "identity") { assert IdentitySignUp.available?("test") }
    with_env("BILLIE_WEB_SIGN_UP" => nil) { assert IdentitySignUp.available?("development") }
    with_env("BILLIE_WEB_SIGN_UP" => "devise") { assert_not IdentitySignUp.available?("development") }
    with_env("BILLIE_DB_ENV" => "production", "BASE_URL" => "https://billieweather.com", "BILLIE_WEB_POLICY_VERSION" => nil) do
      assert_not IdentitySignUp.available?("production") # policies must be published first
    end
    with_env("BILLIE_DB_ENV" => "development", "BASE_URL" => "https://billieweather.com", "BILLIE_WEB_POLICY_VERSION" => POLICY) do
      assert_not IdentitySignUp.available?("production")
    end
  end

  test "the Identity origin is the production one unless an https override is configured" do
    with_env("BILLIE_IDENTITY_PUBLIC_URL" => nil) do
      assert_equal "https://id.billieweather.com", IdentitySignUp.public_url("production")
      assert_equal "http://localhost:8100", IdentitySignUp.public_url("development")
    end
    with_env("BILLIE_IDENTITY_PUBLIC_URL" => "http://id.example.test") { assert_equal "https://id.billieweather.com", IdentitySignUp.public_url("production") }
    with_env("BILLIE_IDENTITY_PUBLIC_URL" => "https://id.example.test/") { assert_equal "https://id.example.test", IdentitySignUp.public_url("production") }
  end
end
