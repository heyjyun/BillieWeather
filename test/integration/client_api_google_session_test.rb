require "test_helper"

# Passwordless "Sign in with Google" in the apps: POST /api/client/v1/session/google exchanges a
# single-use Ed25519 assertion signed by services/identity-api for the normal app session token.
class ClientApiGoogleSessionTest < ActionDispatch::IntegrationTest
  KEY = OpenSSL::PKey.generate_key("ED25519")
  OTHER_KEY = OpenSSL::PKey.generate_key("ED25519")

  setup do
    @user = create(:onboarded_user, email: "google-user@example.com", nickname: "Billie", usage_region: "US")
    @user.update_columns(google_uid: "1098765")
    @previous_key = ENV["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"]
    ENV["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"] = KEY.public_to_pem
    @previous_issuers = ENV["BILLIE_IDENTITY_ASSERTION_ISSUERS"]
    ENV["BILLIE_IDENTITY_ASSERTION_ISSUERS"] = "http://identity.test"
    ClientApi::GoogleAssertion.replay_store = ActiveSupport::Cache::MemoryStore.new
  end

  teardown do
    ENV["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"] = @previous_key
    ENV["BILLIE_IDENTITY_ASSERTION_ISSUERS"] = @previous_issuers
    ClientApi::GoogleAssertion.replay_store = nil
  end

  def b64(data) = Base64.urlsafe_encode64(data, padding: false)

  def assertion(key: KEY, header: {}, **overrides)
    now = Time.current.to_i
    claims = {iss: "http://identity.test", aud: "billieweather-client-session", sub: @user.id.to_s, google_uid: "1098765",
              email: "google-user@example.com", env: "test", iat: now, exp: now + 60, jti: SecureRandom.urlsafe_base64(24)}.merge(overrides).compact
    data = "#{b64({alg: "EdDSA", typ: "JWT", kid: "test"}.merge(header).to_json)}.#{b64(claims.to_json)}"
    "#{data}.#{b64(key.sign(nil, data))}"
  end

  def google_sign_in(token = assertion, **extra)
    post "/api/client/v1/session/google", params: {assertion: token, **extra}, as: :json
    response.parsed_body
  end

  test "a valid assertion signs in exactly like the password endpoint, once" do
    token = assertion
    body = google_sign_in(token)
    assert_response :created
    assert_includes response.headers["Cache-Control"], "no-store"
    assert body["token"].present?
    assert Time.iso8601(body["expires_at"]) > 29.days.from_now
    assert_equal %w[badges email iana_time_zone locale nickname owner_id registered_at time_zone usage_region], body["account"].keys.sort
    assert_equal @user.reload.finance_owner_uid, body.dig("account", "owner_id")
    assert_not_nil @user.last_seen_at

    get "/api/client/v1/account", headers: {"Authorization" => "Bearer #{body["token"]}"}, as: :json
    assert_response :success

    # Single use.
    assert_equal "invalid_assertion", google_sign_in(token)["error"]
    assert_response :unauthorized

    # Sign-out keeps working for this session.
    delete "/api/client/v1/session", headers: {"Authorization" => "Bearer #{body["token"]}"}, as: :json
    assert_response :no_content
    get "/api/client/v1/account", headers: {"Authorization" => "Bearer #{body["token"]}"}, as: :json
    assert_response :unauthorized
  end

  test "forged, tampered, other-key and wrong-algorithm assertions are refused" do
    good = assertion
    header, payload, signature = good.split(".")
    forged_payload = b64(JSON.parse(Base64.urlsafe_decode64(payload + "=" * ((4 - payload.length % 4) % 4))).merge("sub" => "999").to_json)
    [
      assertion(key: OTHER_KEY),
      "#{header}.#{forged_payload}.#{signature}",
      assertion(header: {alg: "none"}),
      assertion(header: {alg: "HS256"}),
      assertion(header: {crit: ["exp"]}),
      "#{b64({alg: "none"}.to_json)}.#{payload}.",
      "not-a-jwt",
      good + "x"
    ].each do |token|
      assert_equal "invalid_assertion", google_sign_in(token)["error"], token
      assert_response :unauthorized
    end
  end

  test "claims are checked: audience, environment, lifetime, identity, address" do
    now = Time.current.to_i
    [
      {aud: "billieweather-web"},
      {env: "production"},
      {env: "development"},
      {env: nil},
      {iat: now, exp: now + 600},
      {iat: now + 120, exp: now + 180},
      {sub: "abc"},
      {sub: (@user.id + 1000).to_s},
      {google_uid: "someone-else"},
      {email: "other@example.com"},
      {jti: "short"},
      {iss: nil},
      {iss: ""},
      {iss: "https://identity.evil.example"},
      {iss: "http://identity.test/"},
      {iss: ["http://identity.test"]},
      {binding: "device_code"},
      {binding: 1}
    ].each do |change|
      assert_equal "invalid_assertion", google_sign_in(assertion(**change))["error"], change.inspect
    end
    assert_equal "assertion_expired", google_sign_in(assertion(iat: now - 200, exp: now - 140))["error"]
    assert_response :unauthorized
  end

  test "the issuer is pinned to this environment's identity service" do
    # Default: the origin the website already uses for identity (IdentitySignUp.public_url).
    ENV["BILLIE_IDENTITY_ASSERTION_ISSUERS"] = nil
    assert_equal [IdentitySignUp.public_url], ClientApi::GoogleAssertion.expected_issuers
    assert_equal "invalid_assertion", google_sign_in(assertion)["error"], "signed by the right key but issued elsewhere"
    google_sign_in(assertion(iss: IdentitySignUp.public_url))
    assert_response :created
    # An explicit list (a deployment whose identity service has another public origin).
    ENV["BILLIE_IDENTITY_ASSERTION_ISSUERS"] = "https://id.example.test/, http://identity.test"
    assert_equal %w[https://id.example.test http://identity.test], ClientApi::GoogleAssertion.expected_issuers
    google_sign_in(assertion(iss: "https://id.example.test"))
    assert_response :created
    # Origins are case-insensitive on both sides (VL2-9): an identity PUBLIC_URL with upper-case letters still matches.
    google_sign_in(assertion(iss: "https://ID.Example.test"))
    assert_response :created
    assert_equal "invalid_assertion", google_sign_in(assertion(iss: IdentitySignUp.public_url))["error"]
  end

  test "the binding claim identity signs is accepted, and so is its absence (older identity builds)" do
    %w[loopback app browser legacy].each do |binding|
      google_sign_in(assertion(binding: binding))
      assert_response :created, binding
    end
    google_sign_in(assertion)
    assert_response :created
  end

  test "an account whose Google link changed or that may not sign in gets no token" do
    @user.update_columns(google_uid: nil)
    assert_equal "invalid_assertion", google_sign_in["error"]
    @user.update_columns(google_uid: "1098765", locked_at: Time.current, failed_attempts: User.maximum_attempts)
    assert_equal "locked", google_sign_in["error"]
    @user.update_columns(locked_at: nil, failed_attempts: 0, email: "changed@example.com")
    assert_equal "invalid_assertion", google_sign_in["error"], "the address changed since identity signed"
  end

  test "without a configured public key the endpoint is unavailable" do
    ENV["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"] = nil
    assert_equal "google_unavailable", google_sign_in["error"]
    assert_response :service_unavailable
    ENV["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"] = KEY.private_to_pem # a private key is never accepted as the verifier
    assert_equal "google_unavailable", google_sign_in["error"]
  end

  test "the expected environment follows BILLIE_DB_ENV, so Development assertions fail in Production" do
    previous = ENV["BILLIE_DB_ENV"]
    ENV["BILLIE_DB_ENV"] = "production"
    assert_equal "production", ClientApi::GoogleAssertion.expected_environment
    assert_equal "invalid_assertion", google_sign_in(assertion(env: "development"))["error"]
    google_sign_in(assertion(env: "production"))
    assert_response :created
    ENV["BILLIE_DB_ENV"] = "development"
    assert_equal "development", ClientApi::GoogleAssertion.expected_environment
    ENV["BILLIE_DB_ENV"] = "local"
    assert_equal "test", ClientApi::GoogleAssertion.expected_environment
  ensure
    ENV["BILLIE_DB_ENV"] = previous
  end

  test "a missing assertion is a bad request" do
    post "/api/client/v1/session/google", params: {}, as: :json
    assert_response :bad_request
  end
end
