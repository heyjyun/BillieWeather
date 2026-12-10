require "test_helper"

# VL2-D adversarial checks for b40cd4a7 (fresh proof before account deletion / erasing cloud finance data).
# Google is mocked (OmniAuth test mode); assertions are signed with a key generated here. Synthetic users only.
# Place under test/integration/ in an export.
class VL2DReauthAdversarialTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  PASSWORD = "Gr33nCloud!Rain&2026"
  GOOGLE_UID = "google-subject-vl2d"
  KEY = OpenSSL::PKey.generate_key("ED25519")

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @env = ENV.to_h.slice("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY")
    ENV["GOOGLE_CLIENT_ID"] = "billie-test.apps.googleusercontent.com"
    ENV["GOOGLE_CLIENT_SECRET"] = "test-google-client-secret"
    ENV["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"] = KEY.public_to_pem
    ClientApi::GoogleAssertion.replay_store = ActiveSupport::Cache::MemoryStore.new
    @test_mode = OmniAuth.config.test_mode
    @mock_auth = OmniAuth.config.mock_auth.dup
    OmniAuth.config.test_mode = true
  end

  teardown do
    OmniAuth.config.test_mode = @test_mode
    OmniAuth.config.mock_auth = @mock_auth
    ClientApi::GoogleAssertion.replay_store = nil
    %w[GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY].each { |n| @env.key?(n) ? ENV[n] = @env[n] : ENV.delete(n) }
  end

  def google_only!(user = @user) = user.update_columns(google_uid: GOOGLE_UID, password_chosen_at: nil)

  def rule!(user = @user) = Finance::MerchantRule.create!(user: user, merchant_key: "coffee #{SecureRandom.hex(2)}", category: "Food & dining")

  def rules(user = @user) = Finance::MerchantRule.where(user_id: user.id).count

  def app_auth(user = @user) = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}

  def assertion(user: @user, **overrides)
    now = Time.current.to_i
    claims = {iss: IdentitySignUp.public_url, aud: "billieweather-client-session", sub: user.id.to_s, google_uid: GOOGLE_UID,
              email: user.email, env: "test", iat: now, exp: now + 60, jti: SecureRandom.urlsafe_base64(24)}.merge(overrides)
    b64 = ->(data) { Base64.urlsafe_encode64(data, padding: false) }
    data = "#{b64.call({alg: "EdDSA", typ: "JWT"}.to_json)}.#{b64.call(claims.to_json)}"
    "#{data}.#{b64.call(KEY.sign(nil, data))}"
  end

  def confirm_with_google(purpose)
    OmniAuth.config.mock_auth[:google_oauth2] = OmniAuth::AuthHash.new(provider: "google_oauth2", uid: GOOGLE_UID, info: {email: @user.email},
      extra: {id_info: {sub: GOOGLE_UID, email: @user.email, email_verified: true}})
    post user_google_oauth2_omniauth_authorize_path(reauth: purpose)
    follow_redirect!
  end

  test "an assertion already exchanged for an app session cannot then erase the cloud database" do
    google_only!
    rule!
    used = assertion
    post "/api/client/v1/session/google", params: {assertion: used}, as: :json
    assert_response :success, response.body
    delete "/api/client/v1/finance", params: {confirm: "delete", google_assertion: used}, headers: app_auth, as: :json
    assert_response :forbidden
    assert_equal 1, rules
  end

  test "an assertion spent on erasure cannot then be exchanged for an app session" do
    google_only!
    rule!
    proof = assertion
    delete "/api/client/v1/finance", params: {confirm: "delete", google_assertion: proof}, headers: app_auth, as: :json
    assert_response :success
    post "/api/client/v1/session/google", params: {assertion: proof}, as: :json
    assert_includes [401, 403, 422], response.status
  end

  test "another person's valid assertion does not let me erase my data, nor theirs" do
    google_only!
    other = create(:onboarded_user, email: "vl2d-other@example.com")
    other.update_columns(google_uid: "google-subject-other", password_chosen_at: nil)
    rule!
    rule!(other)
    theirs = assertion(user: other, google_uid: "google-subject-other")
    delete "/api/client/v1/finance", params: {confirm: "delete", google_assertion: theirs}, headers: app_auth, as: :json
    assert_response :forbidden
    assert_equal [1, 1], [rules, rules(other)]
  end

  test "a password account cannot use a Google assertion when it has no Google identity" do
    rule!
    delete "/api/client/v1/finance", params: {confirm: "delete", google_assertion: assertion}, headers: app_auth, as: :json
    assert_response :forbidden
    assert_equal 1, rules
  end

  test "non-string proofs (arrays, hashes) are refused without a 500 and erase nothing" do
    rule!
    auth = app_auth
    [{current_password: [PASSWORD]}, {current_password: {x: PASSWORD}}, {google_assertion: ["a"]}].each do |extra|
      delete "/api/client/v1/finance", params: {confirm: "delete"}.merge(extra), headers: auth, as: :json
      assert_response :forbidden
    end
    sign_in @user
    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email, current_password: [PASSWORD]}}
    assert_response :see_other
    delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: {a: PASSWORD}}}
    assert User.exists?(@user.id)
    assert_equal 1, rules
  end

  test "a live website Google confirmation is not a proof for the app API" do
    google_only!
    rule!
    sign_in @user
    confirm_with_google("financial_data_deletion")
    assert UserSession.where(user_id: @user.id, kind: "web").where.not(reauth_verified_at: nil).exists?
    delete "/api/client/v1/finance", params: {confirm: "delete"}, headers: app_auth, as: :json
    assert_response :forbidden
    assert_equal 1, rules
  end

  test "a website Google confirmation does not survive sign-out and sign-in" do
    google_only!
    rule!
    sign_in @user
    confirm_with_google("financial_data_deletion")
    sign_out @user
    sign_in @user
    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal 1, rules
  end

  # OBSERVATION probe: a website confirmation made before Google was unlinked is still consumed after it.
  test "probe: confirmation recorded, then the Google identity is unlinked" do
    google_only!
    rule!
    sign_in @user
    confirm_with_google("financial_data_deletion")
    @user.update_columns(google_uid: nil)
    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    puts "VL2D-PROBE confirmation after unlink: rules left=#{rules}"
  end

  # ---- lead's explicit matrix (L1..L5), each on the website with a mocked Google confirmation

  def browser_for(user, google_uid: GOOGLE_UID)
    open_session do |s|
      s.post user_session_path, params: {user: {email: user.email, password: PASSWORD}}
      OmniAuth.config.mock_auth[:google_oauth2] = OmniAuth::AuthHash.new(provider: "google_oauth2", uid: google_uid, info: {email: user.email},
        extra: {id_info: {sub: google_uid, email: user.email, email_verified: true}})
    end
  end

  def confirm_in(s, purpose, user, google_uid: GOOGLE_UID)
    OmniAuth.config.mock_auth[:google_oauth2] = OmniAuth::AuthHash.new(provider: "google_oauth2", uid: google_uid, info: {email: user.email},
      extra: {id_info: {sub: google_uid, email: user.email, email_verified: true}})
    s.post user_google_oauth2_omniauth_authorize_path(reauth: purpose)
    s.follow_redirect!
  end

  test "L1 a proof for one action is not accepted for the other, in either direction" do
    google_only!
    rule!
    s = browser_for(@user)
    confirm_in(s, "financial_data_deletion", @user)
    s.delete user_registration_path, params: {user: {confirm_email: @user.email}}
    assert User.exists?(@user.id), "financial-data proof deleted the account"
    confirm_in(s, "account_deletion", @user)
    s.delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal 1, rules, "account-deletion proof erased the financial data"
  end

  test "L2 a consumed proof cannot be reused" do
    google_only!
    rule!
    s = browser_for(@user)
    confirm_in(s, "financial_data_deletion", @user)
    s.delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal 0, rules
    rule!
    s.delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal 1, rules, "consumed proof was reused"
  end

  test "L3 a proof older than its lifetime is refused" do
    google_only!
    rule!
    s = browser_for(@user)
    confirm_in(s, "financial_data_deletion", @user)
    travel 11.minutes do
      s.delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
      assert_equal 1, rules, "stale proof accepted"
      s.delete user_registration_path, params: {user: {confirm_email: @user.email}}
      assert User.exists?(@user.id)
    end
  end

  test "L4 a proof from another session or device of the same user is refused" do
    google_only!
    rule!
    phone = browser_for(@user)
    laptop = browser_for(@user)
    confirm_in(phone, "financial_data_deletion", @user)
    laptop.delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal 1, rules, "proof from another browser session accepted"
    delete "/api/client/v1/finance", params: {confirm: "delete"}, headers: app_auth, as: :json
    assert_response :forbidden
    assert_equal 1, rules, "website proof accepted by an app session"
  end

  test "L5 user A's proof is refused in user B's session" do
    google_only!
    other = create(:onboarded_user, email: "vl2d-b@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    other.update_columns(google_uid: "google-subject-b", password_chosen_at: nil)
    rule!
    rule!(other)
    a = browser_for(@user)
    confirm_in(a, "financial_data_deletion", @user)
    b = browser_for(other, google_uid: "google-subject-b")
    # B finishes a Google round trip that returns A's identity: must be a mismatch, not a confirmation.
    confirm_in(b, "financial_data_deletion", other, google_uid: GOOGLE_UID)
    b.delete finance_financial_data_path, params: {financial_data: {confirm_email: other.email}}
    assert_equal 1, rules(other), "B erased with A's Google identity"
    # B types A's password: wrong for B.
    b.delete finance_financial_data_path, params: {financial_data: {confirm_email: other.email, current_password: "A-#{PASSWORD}"}}
    assert_equal 1, rules(other)
    # A's live confirmation is not visible from B's session row.
    b_session = UserSession.where(user_id: other.id, kind: "web").active.order(:id).last
    refute RecentAuthentication.consume_google!(b_session, "financial_data_deletion")
    refute RecentAuthentication.google_verified!(b_session, user: @user, google_uid: GOOGLE_UID, purpose: "financial_data_deletion")
    assert_equal [1, 1], [rules, rules(other)]
  end

  test "a lockout reached through the app API also locks the website and erases nothing" do
    rule!
    auth = app_auth
    Devise.maximum_attempts.times do
      delete "/api/client/v1/finance", params: {confirm: "delete", current_password: "nope-#{SecureRandom.hex(2)}"}, headers: auth, as: :json
    end
    assert @user.reload.access_locked?
    delete "/api/client/v1/finance", params: {confirm: "delete", current_password: PASSWORD}, headers: auth, as: :json
    assert_response :forbidden
    assert_equal "locked", response.parsed_body["error"]
    assert_equal 1, rules
  end
end
