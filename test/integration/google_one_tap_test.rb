require "test_helper"
require "openssl"
require_relative "../support/billie_method_stub"

# Google One Tap / FedCM: ID tokens are signed here with a locally generated RSA key and the Google JWKS
# fetch is stubbed (mocked provider); nothing contacts Google.
class GoogleOneTapTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub

  CLIENT_ID = "billie-test.apps.googleusercontent.com"
  PASSWORD = "G00gle!ExistingAccount&2026"
  KEY = OpenSSL::PKey::RSA.generate(2048)
  ROTATED_KEY = OpenSSL::PKey::RSA.generate(2048)
  OTHER_KEY = OpenSSL::PKey::RSA.generate(2048)

  setup do
    @google_environment = ENV.values_at("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET")
    ENV["GOOGLE_CLIENT_ID"] = CLIENT_ID
    ENV["GOOGLE_CLIENT_SECRET"] = "test-google-client-secret"
    GoogleIdTokenVerifier.reset_cache!
    @jwks = [jwk(KEY, "kid-1")]
    @jwks_fetches = 0
  end

  teardown do
    GoogleIdTokenVerifier.reset_cache!
    %w[GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET].zip(@google_environment).each do |name, value|
      value.nil? ? ENV.delete(name) : ENV[name] = value
    end
  end

  test "sign-in and sign-up pages render branded buttons and One Tap configuration" do
    get new_user_session_path
    assert_response :success
    assert_select "form[action='#{user_google_oauth2_omniauth_authorize_path}'] button", text: /Sign in with Google/ do
      assert_select "svg.bw-google-logo[aria-hidden='true']"
    end
    assert_select "[data-google-one-tap][data-client-id='#{CLIENT_ID}'][data-context='signin'][data-endpoint='#{user_google_one_tap_path}'][data-disable-auto-select='false']"
    assert_select "script[src='/billie-google-one-tap.js']"
    nonce = css_select("[data-google-one-tap]").first["data-nonce"]
    assert nonce.length >= 32
    refute_includes response.body, "test-google-client-secret"

    get new_user_registration_path
    assert_select "form[action='#{user_google_oauth2_omniauth_authorize_path}'] button", text: /Sign up with Google/
    assert_select "[data-google-one-tap][data-context='signup'][data-nonce='#{nonce}']"
  end

  test "localized button text" do
    get new_user_session_path(locale: "ja")
    assert_select ".bw-google-button", text: /Google でログイン/
    get new_user_registration_path(locale: "es")
    assert_select ".bw-google-button", text: /Registrarse con Google/
  end

  test "not configured: no One Tap on the page and the endpoint is unavailable" do
    ENV.delete("GOOGLE_CLIENT_SECRET")
    get new_user_session_path
    assert_select "[data-google-one-tap]", count: 0
    assert_select "script[src='/billie-google-one-tap.js']", count: 0
    assert_select "button[disabled]", text: /Sign in with Google/

    with_jwks do
      assert_no_difference "User.count" do
        post user_google_one_tap_path, params: {credential: id_token}
      end
    end
    assert_redirected_to new_user_session_path
    assert_equal I18n.t("billie.auth.google_service_unavailable"), flash[:alert]
    assert_equal 0, @jwks_fetches
    assert_not_signed_in
  end

  test "a valid token signs in the linked user and ignores identity parameters" do
    user = existing_user(email: "linked@example.com", google_uid: "google-subject-123")
    nonce = page_nonce
    with_jwks do
      assert_no_difference ["User.count", "Team.count"] do
        post user_google_one_tap_path, params: {credential: id_token(nonce: nonce, email: "linked@example.com"),
                                                email: "attacker@example.com", sub: "attacker-subject", uid: "attacker-subject"}
      end
    end
    assert_redirected_to finance_dashboard_path
    assert_equal I18n.t("billie.auth.google_signed_in"), flash[:login_toast]
    assert_includes response.headers["Cache-Control"], "no-store"
    get finance_dashboard_path
    assert_response :success
    assert_equal "linked@example.com", user.reload.email
  end

  test "a new verified identity goes to the region step and then creates the account" do
    nonce = page_nonce
    with_jwks do
      assert_no_difference "User.count" do
        post user_google_one_tap_path, params: {credential: id_token(nonce: nonce, sub: "brand-new-subject", email: "New.Person@Example.com")}
      end
    end
    assert_redirected_to new_google_region_path
    assert_difference "User.count", 1 do
      post google_region_path, params: {user: {usage_region: "US", nickname: "Neo"}}
    end
    assert_redirected_to finance_dashboard_path
    user = User.find_by!(google_uid: "brand-new-subject")
    assert_equal "new.person@example.com", user.email
  end

  class FailingDelivery
    def initialize(*) = nil
    def deliver!(_mail) = raise("simulated mail outage for new.person@example.com")
  end
  ActionMailer::Base.add_delivery_method :billie_failing_test_delivery, FailingDelivery

  test "a failing welcome email never breaks or rolls back Google sign-up" do
    previous_adapter = ActiveJob::Base.queue_adapter
    previous_delivery = WelcomeMailer.delivery_method
    previous_raise = WelcomeMailer.raise_delivery_errors
    # Production runs Active Job inline: delivery happens inside the sign-up request.
    ActiveJob::Base.queue_adapter = :inline
    WelcomeMailer.delivery_method = :billie_failing_test_delivery
    WelcomeMailer.raise_delivery_errors = true
    log = StringIO.new
    previous_logger = Rails.logger
    Rails.logger = ActiveSupport::Logger.new(log)

    nonce = page_nonce
    with_jwks do
      post user_google_one_tap_path, params: {credential: id_token(nonce: nonce, sub: "brand-new-subject", email: "new.person@example.com")}
    end
    assert_redirected_to new_google_region_path
    assert_difference ["User.count", "Team.count"], 1 do
      post google_region_path, params: {user: {usage_region: "US", nickname: "Neo"}}
    end
    assert_redirected_to finance_dashboard_path
    assert User.exists?(google_uid: "brand-new-subject", email: "new.person@example.com")
    get finance_dashboard_path
    assert_response :success
    assert_includes log.string, "optional welcome email failed: RuntimeError"
    refute_includes log.string, "simulated mail outage"
  ensure
    Rails.logger = previous_logger if previous_logger
    ActiveJob::Base.queue_adapter = previous_adapter if previous_adapter
    WelcomeMailer.delivery_method = previous_delivery if previous_delivery
    WelcomeMailer.raise_delivery_errors = previous_raise unless previous_raise.nil?
  end

  test "an existing email requires the password before Google is linked" do
    user = existing_user(email: "google-reader@example.com")
    nonce = page_nonce
    with_jwks do
      post user_google_one_tap_path, params: {credential: id_token(nonce: nonce)}
    end
    assert_redirected_to new_user_session_path
    assert_equal I18n.t("billie.auth.google_link_required"), flash[:notice]
    assert_nil user.reload.google_uid
    assert_not_signed_in

    post user_session_path, params: {user: {email: user.email, password: PASSWORD}}
    assert_redirected_to finance_dashboard_path
    assert_equal "google-subject-123", user.reload.google_uid
  end

  test "invalid tokens are rejected without signing in or creating accounts" do
    existing_user(email: "google-reader@example.com", google_uid: "google-subject-123")
    now = Time.current.to_i
    cases = {
      "wrong audience" => ->(nonce) { id_token(nonce: nonce, aud: "someone-else.apps.googleusercontent.com") },
      "multiple audiences" => ->(nonce) { id_token(nonce: nonce, aud: [CLIENT_ID, "other"]) },
      "wrong issuer" => ->(nonce) { id_token(nonce: nonce, iss: "https://evil.example.com") },
      "expired" => ->(nonce) { id_token(nonce: nonce, iat: now - 7200, exp: now - 3600) },
      "issued in the future" => ->(nonce) { id_token(nonce: nonce, iat: now + 3600, exp: now + 7200) },
      "bad signature" => ->(nonce) { id_token(nonce: nonce, key: OTHER_KEY) },
      "unverified email" => ->(nonce) { id_token(nonce: nonce, email_verified: false) },
      "unverified string email" => ->(nonce) { id_token(nonce: nonce, email_verified: "false") },
      "wrong nonce" => ->(_nonce) { id_token(nonce: "a-different-nonce-value-123456") },
      "missing nonce" => ->(_nonce) { id_token(nonce: nil) },
      "unknown kid" => ->(nonce) { id_token(nonce: nonce, kid: "kid-unknown") },
      "HS256" => ->(nonce) { JWT.encode(claims(nonce: nonce), "secret", "HS256", {kid: "kid-1"}) },
      "alg none" => ->(nonce) { JWT.encode(claims(nonce: nonce), nil, "none", {kid: "kid-1"}) },
      "garbage" => ->(_nonce) { "not.a.jwt" }
    }
    cases.each do |name, build|
      reset!
      GoogleIdTokenVerifier.reset_cache!
      nonce = page_nonce
      with_jwks do
        assert_no_difference "User.count", name do
          post user_google_one_tap_path, params: {credential: build.call(nonce)}
        end
      end
      assert_redirected_to new_user_session_path, name
      assert_equal I18n.t("billie.auth.google_unverified_identity"), flash[:alert], name
      assert_not_signed_in(name)
    end
  end

  test "a token cannot be replayed without a fresh page nonce" do
    existing_user(email: "google-reader@example.com", google_uid: "google-subject-123")
    nonce = page_nonce
    token = id_token(nonce: nonce)
    with_jwks do
      post user_google_one_tap_path, params: {credential: token}
      assert_redirected_to finance_dashboard_path
      delete destroy_user_session_path
      post user_google_one_tap_path, params: {credential: token}
    end
    assert_redirected_to new_user_session_path
    assert_not_signed_in
  end

  test "a non-string credential is rejected" do
    nonce = page_nonce
    with_jwks do
      post user_google_one_tap_path, params: {credential: {sub: "x", email: "a@example.com"}, nonce: nonce}
    end
    assert_redirected_to new_user_session_path
    assert_equal 0, @jwks_fetches
    assert_not_signed_in
  end

  test "key rotation refetches the JWKS once for an unknown kid and honours Cache-Control" do
    user = existing_user(email: "google-reader@example.com", google_uid: "google-subject-123")
    with_jwks do
      sign_in_with_one_tap(kid: "kid-1")
      assert_equal 1, @jwks_fetches
      delete destroy_user_session_path

      # Cached: a second login with the same kid does not refetch.
      sign_in_with_one_tap(kid: "kid-1")
      assert_equal 1, @jwks_fetches
      delete destroy_user_session_path

      # Google rotates keys: the new kid triggers exactly one refetch.
      @jwks = [jwk(KEY, "kid-1"), jwk(ROTATED_KEY, "kid-2")]
      sign_in_with_one_tap(kid: "kid-2", key: ROTATED_KEY)
      assert_equal 2, @jwks_fetches
      delete destroy_user_session_path

      # A kid still unknown after a refetch is rejected, and repeated unknown kids are throttled.
      travel 1.minute do
        nonce = page_nonce
        post user_google_one_tap_path, params: {credential: id_token(nonce: nonce, kid: "kid-3")}
        assert_redirected_to new_user_session_path
        assert_equal 3, @jwks_fetches
        nonce = page_nonce
        post user_google_one_tap_path, params: {credential: id_token(nonce: nonce, kid: "kid-4")}
        assert_redirected_to new_user_session_path
        assert_equal 3, @jwks_fetches
      end

      # After max-age the cache expires and is refreshed.
      travel 2.hours do
        sign_in_with_one_tap(kid: "kid-1")
        assert_equal 4, @jwks_fetches
      end
    end
    assert user.reload.google_uid
  end

  test "CSRF: a POST without the authenticity token is refused before verification" do
    existing_user(email: "google-reader@example.com", google_uid: "google-subject-123")
    with_forgery_protection do
      nonce = page_nonce
      token = css_select("meta[name='csrf-token']").first["content"]
      with_jwks do
        post user_google_one_tap_path, params: {credential: id_token(nonce: nonce)}
        assert_redirected_to new_user_session_path
        assert_equal I18n.t("billie.auth.page_expired"), flash[:alert]
        assert_equal 0, @jwks_fetches
        assert_not_signed_in

        nonce = page_nonce
        token = css_select("meta[name='csrf-token']").first["content"]
        post user_google_one_tap_path, params: {credential: id_token(nonce: nonce), authenticity_token: token}
        assert_redirected_to finance_dashboard_path
      end
    end
  end

  test "signing out disables One Tap auto-select on the next sign-in page only" do
    user = existing_user(email: "google-reader@example.com")
    sign_in user
    delete destroy_user_session_path
    get new_user_session_path
    assert_select "[data-google-one-tap][data-disable-auto-select='true']"
    get new_user_session_path
    assert_select "[data-google-one-tap][data-disable-auto-select='false']"
  end

  test "the One Tap script initialises GIS once, without auto-select, and fails silently" do
    script = Rails.root.join("public/billie-google-one-tap.js").read
    assert_includes script, "https://accounts.google.com/gsi/client"
    assert_includes script, "use_fedcm_for_prompt: true"
    assert_includes script, "itp_support: true"
    assert_includes script, "auto_select: false"
    assert_includes script, "cancel_on_tap_outside: true"
    assert_includes script, "disableAutoSelect()"
    assert_includes script, "authenticity_token"
    assert_includes script, "window.BillieGoogleOneTap"
    assert_includes script, ".catch(() => {})"
  end

  private

  def sign_in_with_one_tap(kid:, key: KEY)
    nonce = page_nonce
    post user_google_one_tap_path, params: {credential: id_token(nonce: nonce, kid: kid, key: key)}
    assert_redirected_to finance_dashboard_path
  end

  def page_nonce
    get new_user_session_path
    assert_response :success
    css_select("[data-google-one-tap]").first&.[]("data-nonce")
  end

  def claims(nonce:, sub: "google-subject-123", email: "google-reader@example.com", aud: CLIENT_ID,
    iss: "https://accounts.google.com", email_verified: true, iat: Time.current.to_i, exp: Time.current.to_i + 3600)
    {iss: iss, azp: CLIENT_ID, aud: aud, sub: sub, email: email, email_verified: email_verified,
     nonce: nonce, iat: iat, exp: exp, name: "Alex River", picture: "https://example.com/p.png"}.compact
  end

  def id_token(key: KEY, kid: "kid-1", **options)
    options[:nonce] = "unused-nonce-value-0000000000" unless options.key?(:nonce)
    JWT.encode(claims(**options), key, "RS256", {kid: kid})
  end

  def jwk(key, kid)
    JWT::JWK.new(key.public_key, kid: kid).export.merge(alg: "RS256", use: "sig")
  end

  def with_jwks(&block)
    fetch = lambda do
      @jwks_fetches += 1
      [{keys: @jwks}.to_json, "public, max-age=3600, must-revalidate, no-transform"]
    end
    stub_method(GoogleIdTokenVerifier, :fetch_jwks, fetch) do
      stub_method(Net::HTTP, :new, ->(*) { flunk "One Tap verification must not contact Google in tests" }, &block)
    end
  end

  def assert_not_signed_in(message = nil)
    get finance_dashboard_path
    assert_redirected_to new_user_session_path, message
  end

  def existing_user(**attributes)
    user = create(:user, password: PASSWORD, password_confirmation: PASSWORD, **attributes)
    user.create_default_team
    user
  end

  def with_forgery_protection
    original = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    yield
  ensure
    ActionController::Base.allow_forgery_protection = original
  end
end
