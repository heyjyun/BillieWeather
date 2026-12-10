require "test_helper"

# VL2-c probe for 37ab112d (N-SEC-1). identity signs `iss` = settings.public_origin exactly as configured
# (config.py public_origin: PUBLIC_URL with only the trailing "/" removed). Rails downcases the EXPECTED issuers
# but compares the CLAIM as received, so an identity PUBLIC_URL with any upper-case letter refuses every
# Google sign-in, although the commit message says "compared case-insensitively".
class GoogleAssertionIssuerCaseProbeTest < ActionDispatch::IntegrationTest
  KEY = OpenSSL::PKey.generate_key("ED25519")

  setup do
    @user = create(:onboarded_user, email: "google-user@example.com", nickname: "Billie", usage_region: "US")
    @user.update_columns(google_uid: "1098765")
    @saved = ENV.to_h.slice("BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY", "BILLIE_IDENTITY_ASSERTION_ISSUERS", "BILLIE_IDENTITY_PUBLIC_URL")
    ENV["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"] = KEY.public_to_pem
    ENV["BILLIE_IDENTITY_ASSERTION_ISSUERS"] = nil
    ClientApi::GoogleAssertion.replay_store = ActiveSupport::Cache::MemoryStore.new
  end

  teardown do
    %w[BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY BILLIE_IDENTITY_ASSERTION_ISSUERS BILLIE_IDENTITY_PUBLIC_URL].each { |k| ENV[k] = @saved[k] }
    ClientApi::GoogleAssertion.replay_store = nil
  end

  def b64(data) = Base64.urlsafe_encode64(data, padding: false)

  def assertion(iss)
    now = Time.current.to_i
    claims = {iss: iss, aud: "billieweather-client-session", sub: @user.id.to_s, google_uid: "1098765",
              email: "google-user@example.com", env: "test", iat: now, exp: now + 60, jti: SecureRandom.urlsafe_base64(24)}
    data = "#{b64({alg: "EdDSA", typ: "JWT", kid: "test"}.to_json)}.#{b64(claims.to_json)}"
    "#{data}.#{b64(KEY.sign(nil, data))}"
  end

  test "an identity origin configured with upper case signs an iss Rails refuses" do
    origin = "https://ID.Example.test"
    ENV["BILLIE_IDENTITY_PUBLIC_URL"] = origin # both services configured with the same value
    post "/api/client/v1/session/google", params: {assertion: assertion(origin)}, as: :json
    assert_response :created, "iss equal to the configured origin must be accepted (case-insensitive by the commit's own claim)"
  end

  test "the same refusal through the explicit issuer list" do
    ENV["BILLIE_IDENTITY_ASSERTION_ISSUERS"] = "https://ID.Example.test"
    post "/api/client/v1/session/google", params: {assertion: assertion("https://ID.Example.test")}, as: :json
    assert_response :created
  end
end
