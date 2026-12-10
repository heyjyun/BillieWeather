require "test_helper"

# Irreversible actions need a recent proof of one of the account's sign-in methods (RecentAuthentication,
# docs/architecture/account-reauthentication.md): a live session and the typed email are not enough.
# Google is mocked (OmniAuth test mode); app assertions are signed with a key generated here.
class SensitiveActionReauthenticationTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  PASSWORD = "Gr33nCloud!Rain&2026"
  GOOGLE_UID = "google-subject-reauth"
  KEY = OpenSSL::PKey.generate_key("ED25519")

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @environment = ENV.to_h.slice("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY")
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
    %w[GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY].each do |name|
      @environment.key?(name) ? ENV[name] = @environment[name] : ENV.delete(name)
    end
  end

  def google_auth(uid: GOOGLE_UID, email: @user.email)
    OmniAuth::AuthHash.new(provider: "google_oauth2", uid: uid, info: {email: email},
      extra: {id_info: {sub: uid, email: email, email_verified: true}})
  end

  # The Settings button: a POST to the ordinary Google start with the purpose, then Google's (mocked) answer.
  def confirm_with_google(purpose, auth: google_auth)
    OmniAuth.config.mock_auth[:google_oauth2] = auth
    post user_google_oauth2_omniauth_authorize_path(reauth: purpose)
    follow_redirect!
  end

  def google_only!(user = @user)
    user.update_columns(google_uid: GOOGLE_UID, password_chosen_at: nil)
  end

  def rule!(user = @user) = Finance::MerchantRule.create!(user: user, merchant_key: "coffee bar", category: "Food & dining")

  def app_auth(user = @user) = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}

  def assertion(**overrides)
    now = Time.current.to_i
    claims = {iss: IdentitySignUp.public_url, aud: "billieweather-reauth", purpose: "financial_data_deletion",
              sub: @user.id.to_s, google_uid: GOOGLE_UID, email: @user.email, env: "test", iat: now, exp: now + 60, jti: SecureRandom.urlsafe_base64(24)}.merge(overrides)
    b64 = ->(data) { Base64.urlsafe_encode64(data, padding: false) }
    data = "#{b64.call({alg: "EdDSA", typ: "JWT"}.to_json)}.#{b64.call(claims.to_json)}"
    "#{data}.#{b64.call(KEY.sign(nil, data))}"
  end

  # ---- account deletion

  test "an account with its own password that later linked Google is not deleted by the typed email alone" do
    @user.update_columns(google_uid: GOOGLE_UID)
    sign_in @user
    assert_no_difference -> { User.count } do
      delete user_registration_path, params: {user: {confirm_email: @user.email}}
    end
    assert_redirected_to finance_settings_category_path("privacy", anchor: "settings-privacy")
    assert_equal I18n.t("billie.reauth.required"), flash[:alert]

    delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: PASSWORD}}
    refute User.exists?(@user.id)
  end

  test "a Google account is not deleted by the typed email alone, and is after a fresh Google confirmation" do
    google_only!
    sign_in @user
    get finance_settings_category_path("privacy")
    assert_select "#privacy-delete-account input[name='user[current_password]']", count: 0
    assert_select "#privacy-delete-account [data-reauth-google='account_deletion'] form[method='post'][action='#{user_google_oauth2_omniauth_authorize_path(reauth: "account_deletion")}']"

    delete user_registration_path, params: {user: {confirm_email: @user.email}}
    assert User.exists?(@user.id)

    assert_no_difference -> { @user.reload.sign_in_count } do
      confirm_with_google("account_deletion")
    end
    assert_redirected_to finance_settings_category_path("privacy", anchor: "settings-privacy")
    assert_equal I18n.t("billie.reauth.google_confirmed", minutes: 10), flash[:notice]
    follow_redirect!
    assert_select "#privacy-delete-account [data-reauth-confirmed='account_deletion']"
    assert_select "#privacy-delete-data [data-reauth-confirmed]", count: 0

    delete user_registration_path, params: {user: {confirm_email: @user.email}}
    refute User.exists?(@user.id)
  end

  test "a shared team blocker leaves the Google confirmation available" do
    google_only!
    sign_in @user
    team = @user.teams.sole
    member = create(:onboarded_user)
    membership = create(:membership, team: team, user: member)
    confirm_with_google("account_deletion")

    delete user_registration_path, params: {user: {confirm_email: @user.email}}
    assert_includes flash[:alert], team.name
    assert User.exists?(@user.id)

    membership.destroy!
    delete user_registration_path, params: {user: {confirm_email: @user.email}}
    refute User.exists?(@user.id)
  end

  test "a Google confirmation works once, for its purpose, on its session, for ten minutes" do
    google_only!
    rule!
    sign_in @user
    confirm_with_google("account_deletion")
    web_session = UserSession.where(user_id: @user.id, kind: "web").sole
    assert_equal "account_deletion", web_session.reauth_purpose

    # Another purpose: refused, and the confirmation is still there for its own.
    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal I18n.t("billie.reauth.required"), flash[:alert]
    assert_equal 1, Finance::MerchantRule.where(user_id: @user.id).count

    # Another session of the same account has no confirmation.
    other, = UserSession.issue!(@user, kind: "web")
    refute RecentAuthentication.google_verified?(other, "account_deletion")
    refute RecentAuthentication.consume_google!(other, "account_deletion")

    # Too old.
    web_session.update_columns(reauth_verified_at: 11.minutes.ago)
    delete user_registration_path, params: {user: {confirm_email: @user.email}}
    assert User.exists?(@user.id)

    # Used once: a wrong typed email does not spend it, the erasure does, and a second erasure needs a new one.
    confirm_with_google("financial_data_deletion")
    delete finance_financial_data_path, params: {financial_data: {confirm_email: "someone@else.example"}}
    assert_equal 1, Finance::MerchantRule.where(user_id: @user.id).count
    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal 0, Finance::MerchantRule.where(user_id: @user.id).count
    assert_nil web_session.reload.reauth_verified_at
    rule!
    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal 1, Finance::MerchantRule.where(user_id: @user.id).count
  end

  test "another Google account confirms nothing, signs nobody in and links nothing" do
    google_only!
    stranger = create(:onboarded_user, email: "stranger@example.com")
    stranger.update_columns(google_uid: "google-subject-stranger")
    sign_in @user
    [google_auth(uid: "google-subject-stranger", email: stranger.email), # someone else's linked identity
      google_auth(uid: "google-subject-unlinked", email: @user.email),    # same address, different Google identity
      google_auth(uid: "google-subject-new", email: "new-person@example.com")].each do |auth|
      assert_no_difference -> { User.count } do
        confirm_with_google("account_deletion", auth: auth)
      end
      assert_redirected_to finance_settings_category_path("privacy", anchor: "settings-privacy")
      assert_equal I18n.t("billie.reauth.google_mismatch"), flash[:alert]
    end
    assert_nil UserSession.where(user_id: @user.id, kind: "web").sole.reauth_verified_at
    assert_equal GOOGLE_UID, @user.reload.google_uid
    get finance_settings_category_path("privacy")
    assert_response :success, "still signed in as the same account"
    delete user_registration_path, params: {user: {confirm_email: @user.email}}
    assert User.exists?(@user.id)
    failure = LoginEvent.where(user_id: @user.id, authentication_method: "google_reauth", status: "failure")
    assert_equal ["identity_mismatch"], failure.distinct.pluck(:failure_reason)
  end

  test "an ordinary Google sign-in, and an unknown purpose, leave no confirmation" do
    google_only!
    OmniAuth.config.mock_auth[:google_oauth2] = google_auth
    get user_google_oauth2_omniauth_callback_path
    assert_operator @user.reload.sign_in_count, :>=, 1
    confirm_with_google("anything_else")
    assert_nil UserSession.where(user_id: @user.id, kind: "web").active.sole.reauth_verified_at
    delete user_registration_path, params: {user: {confirm_email: @user.email}}
    assert User.exists?(@user.id)
  end

  test "a wrong password deletes nothing and counts toward the account lockout" do
    sign_in @user
    assert_difference -> { @user.reload.failed_attempts }, 1 do
      delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: "not-the-password"}}
    end
    assert_equal I18n.t("billie.reauth.wrong_password"), flash[:alert]
    assert User.exists?(@user.id)
    event = LoginEvent.where(user_id: @user.id, authentication_method: "password_reauth").sole
    assert_equal %w[failure wrong_password], [event.status, event.failure_reason]

    @user.update_columns(failed_attempts: Devise.maximum_attempts - 1)
    delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: "still-not-it"}}
    assert @user.reload.access_locked?
    assert_equal I18n.t("billie.reauth.locked"), flash[:alert]
    get finance_settings_category_path("privacy")
    assert_redirected_to new_user_session_path
  end

  # ---- erasing the financial data

  test "financial data is not erased by the typed email alone, on the website" do
    rule!
    sign_in @user
    get finance_settings_category_path("privacy")
    assert_select "#privacy-delete-data input[name='financial_data[current_password]'][required]"
    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email}}
    assert_equal I18n.t("billie.reauth.required"), flash[:alert]
    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email, current_password: "wrong-password"}}
    assert_equal I18n.t("billie.reauth.wrong_password"), flash[:alert]
    assert_equal 1, Finance::MerchantRule.where(user_id: @user.id).count

    delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email, current_password: PASSWORD}}
    assert_equal 0, Finance::MerchantRule.where(user_id: @user.id).count
    assert_equal %w[failure success], LoginEvent.where(user_id: @user.id, authentication_method: "password_reauth").order(:id).pluck(:status)
  end

  test "the app cannot erase the cloud database with a bearer token and confirm=delete alone" do
    rule!
    auth = app_auth
    delete "/api/client/v1/finance", params: {confirm: "delete"}, headers: auth, as: :json
    assert_response :forbidden
    assert_equal({"error" => "reauthentication_required", "methods" => ["password"]}, response.parsed_body)
    delete "/api/client/v1/finance", params: {confirm: "delete", current_password: "wrong-password"}, headers: auth, as: :json
    assert_response :forbidden
    assert_equal "wrong_password", response.parsed_body["error"]
    assert_equal 1, Finance::MerchantRule.where(user_id: @user.id).count

    delete "/api/client/v1/finance", params: {confirm: "delete", current_password: PASSWORD}, headers: auth, as: :json
    assert_response :success
    assert_equal 0, Finance::MerchantRule.where(user_id: @user.id).count
  end

  test "an app accepts a dedicated Google confirmation for deleting its own cloud data" do
    google_only!
    rule!
    auth = app_auth
    get "/api/client/v1/account", headers: auth, as: :json
    assert_response :success
    assert_equal({"purposes" => ["financial_data_deletion"]}, response.parsed_body.fetch("google_reauthentication"))
    delete "/api/client/v1/finance", params: {confirm: "delete", google_assertion: assertion}, headers: auth, as: :json
    assert_response :success
    assert_equal 0, Finance::MerchantRule.where(user_id: @user.id).count
  end

  test "the app of a Google account erases the cloud database with a fresh single-use assertion for that account" do
    google_only!
    rule!
    auth = app_auth
    delete "/api/client/v1/finance", params: {confirm: "delete"}, headers: auth, as: :json
    assert_equal({"error" => "reauthentication_required", "methods" => ["google"]}, response.parsed_body)
    [assertion(sub: (@user.id + 1).to_s), assertion(google_uid: "another-subject"), assertion(iat: 10.minutes.ago.to_i, exp: 9.minutes.ago.to_i), "garbage"].each do |bad|
      delete "/api/client/v1/finance", params: {confirm: "delete", google_assertion: bad}, headers: auth, as: :json
      assert_response :forbidden
    end
    assert_equal 1, Finance::MerchantRule.where(user_id: @user.id).count

    good = assertion
    delete "/api/client/v1/finance", params: {confirm: "delete", google_assertion: good}, headers: auth, as: :json
    assert_response :success
    rule!
    delete "/api/client/v1/finance", params: {confirm: "delete", google_assertion: good}, headers: auth, as: :json
    assert_response :forbidden, "an assertion is used once"
    assert_equal 1, Finance::MerchantRule.where(user_id: @user.id).count
  end

  # ---- password provenance (users.password_chosen_at)

  test "a refused password change does not mark a later password set by code as chosen" do
    user = User.find(@user.id)
    assert_not user.update_with_password(password: "a brand new passphrase", password_confirmation: "a brand new passphrase",
      current_password: "wrong-password")
    generated = Devise.friendly_token(48)
    user.update!(password: generated, password_confirmation: generated)
    assert_nil user.reload.password_chosen_at
  end

  test "provenance is unknown until a person chooses or types the password, and a generated one clears it" do
    assert_nil @user.reload.password_chosen_at, "no backfill and no guess for a row whose history is unknown"

    post user_session_path, params: {user: {email: @user.email, password: "wrong-password"}}
    assert_nil @user.reload.password_chosen_at
    post user_session_path, params: {user: {email: @user.email, password: PASSWORD}}
    assert @user.reload.password_chosen_at, "a password sign-in on the website"

    @user.update_columns(password_chosen_at: nil)
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    assert_response :created
    assert @user.reload.password_chosen_at, "a password sign-in in the app"

    generated = Devise.friendly_token(48)
    @user.update!(password: generated, password_confirmation: generated)
    assert_nil @user.reload.password_chosen_at, "a password set by code is nobody's"

    raw = @user.send_reset_password_instructions
    put user_password_path, params: {user: {reset_password_token: raw, password: "N3w!Chosen&Password", password_confirmation: "N3w!Chosen&Password"}}
    assert @user.reload.password_chosen_at, "the reset form"

    @user.update_columns(password_chosen_at: nil)
    patch password_finance_settings_path, params: {user: {current_password: "N3w!Chosen&Password", password: "An0ther!Chosen&One", password_confirmation: "An0ther!Chosen&One"}}
    assert @user.reload.valid_password?("An0ther!Chosen&One")
    assert @user.password_chosen_at, "the change-password form"
  end

  test "an account created by Google sign-in has no chosen password, so only Google is offered" do
    auth = google_auth(uid: "google-subject-brand-new", email: "brand-new@example.com")
    created = GoogleSignIn.new(auth: auth, nickname: "Newcomer").call
    assert_nil created.reload.password_chosen_at
    check = RecentAuthentication::Check.new(created, purpose: "account_deletion")
    assert check.google_offered?
    refute check.password_offered?

    # Unknown provenance without Google: the password is the only way (a reset email sets one).
    plain = RecentAuthentication::Check.new(@user, purpose: "account_deletion")
    assert plain.password_only?
    refute plain.pass?
    assert_equal :required, plain.error
  end

  test "confirmations are in Login History but are not sign-ins" do
    google_only!
    rule!
    sign_in @user
    get finance_settings_category_path("privacy")
    assert_no_difference -> { LoginEvent.successful.where(user_id: @user.id).count } do
      confirm_with_google("financial_data_deletion")
    end
    event = LoginEvent.where(user_id: @user.id, authentication_method: "google_reauth").sole
    assert_equal "success", event.status
    assert_equal UserSession.where(user_id: @user.id, kind: "web").sole.id, event.user_session_id
    assert_equal "Google confirmation (irreversible action)", event.method_label
  end
end
