require "test_helper"

# The Production-only branches of website Google sign-in: the BILLIE_WEB_GOOGLE_VERIFIED switch, the
# approved-policy check on the completion step, and the full first/returning journey under those rules.
# Rails.env is stubbed to production only around the code under test; Google is mocked by OmniAuth.
class GoogleProductionGateTest < ActionDispatch::IntegrationTest
  POLICY = "b" * 64
  PRODUCTION = ActiveSupport::EnvironmentInquirer.new("production")
  GOOGLE_KEYS = %w[GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET BILLIE_DB_ENV BILLIE_WEB_GOOGLE_VERIFIED BILLIE_WEB_POLICY_VERSION].freeze

  setup do
    @saved_env = GOOGLE_KEYS.to_h { |name| [name, ENV[name]] }
    ENV["GOOGLE_CLIENT_ID"] = "billie-gate-test.apps.googleusercontent.com"
    ENV["GOOGLE_CLIENT_SECRET"] = "test-gate-google-secret"
    @previous_test_mode = OmniAuth.config.test_mode
    @previous_mock_auth = OmniAuth.config.mock_auth.dup
    OmniAuth.config.test_mode = true
    OmniAuth.config.mock_auth[:google_oauth2] = google_auth
  end

  teardown do
    OmniAuth.config.test_mode = @previous_test_mode
    OmniAuth.config.mock_auth = @previous_mock_auth
    @saved_env.each { |name, value| value.nil? ? ENV.delete(name) : ENV[name] = value }
  end

  def as_production(verified:, policy: POLICY)
    ENV["BILLIE_DB_ENV"] = "production"
    verified ? ENV["BILLIE_WEB_GOOGLE_VERIFIED"] = "1" : ENV.delete("BILLIE_WEB_GOOGLE_VERIFIED")
    policy ? ENV["BILLIE_WEB_POLICY_VERSION"] = policy : ENV.delete("BILLIE_WEB_POLICY_VERSION")
    original = Rails.method(:env)
    Rails.define_singleton_method(:env) { PRODUCTION }
    yield
  ensure
    Rails.define_singleton_method(:env, original)
  end

  test "Production keeps Google hidden until the release switch is set, with the client bound either way" do
    as_production(verified: false) { assert_not GoogleSignIn.configured? }
    as_production(verified: true) { assert GoogleSignIn.configured? }
    ENV.delete("GOOGLE_CLIENT_SECRET")
    as_production(verified: true) { assert_not GoogleSignIn.configured? }
  end

  test "with the switch off, a direct Production callback creates nothing" do
    as_production(verified: false) do
      assert_no_difference "User.count" do
        get user_google_oauth2_omniauth_callback_path
      end
      assert_redirected_to new_user_session_path
    end
  end

  test "Production sign-up requires the approved policy and then needs no email code; repeat logins reuse the account" do
    as_production(verified: true) do
      get user_google_oauth2_omniauth_callback_path
      assert_redirected_to new_google_region_path
      follow_redirect!
      assert_response :success
      assert_select "input[type=checkbox][name='accepted_policy_version'][value=?]", POLICY

      assert_no_difference "User.count" do
        post google_region_path, params: {user: {usage_region: "US", nickname: "Gate"}}
      end
      assert_response :unprocessable_entity

      assert_no_difference "User.count" do
        post google_region_path, params: {user: {usage_region: "US", nickname: "Gate"}, accepted_policy_version: "c" * 64}
      end
      assert_response :unprocessable_entity

      assert_difference "User.count", 1 do
        post google_region_path, params: {user: {usage_region: "US", nickname: "Gate"}, accepted_policy_version: POLICY}
      end
      user = User.find_by!(email: "gate-google@example.com")
      assert_equal "gate-google-subject", user.google_uid
      assert_response :see_other
      assert_not_includes response.location, "/users/sign_in"
    end

    delete destroy_user_session_path
    as_production(verified: true) do
      assert_no_difference "User.count" do
        get user_google_oauth2_omniauth_callback_path
      end
      assert_response :see_other
      assert_not_includes response.location, "/users/sign_in"
      assert_not_includes response.location, "/users/google/region"
    end
    assert_equal 1, User.where(google_uid: "gate-google-subject").count
  end

  test "the verified email sign-up page also offers Google registration" do
    previous = ENV["BILLIE_WEB_SIGN_UP"]
    ENV["BILLIE_WEB_SIGN_UP"] = "identity"
    get new_user_registration_path
    assert_response :success
    assert_select "#verified-registration form.bw-google-form[action=?][method=post]", user_google_oauth2_omniauth_authorize_path
    assert_select "#verified-registration form[data-register]"
  ensure
    previous.nil? ? ENV.delete("BILLIE_WEB_SIGN_UP") : ENV["BILLIE_WEB_SIGN_UP"] = previous
  end

  test "Production completion is refused when the approved policies are not published" do
    as_production(verified: true, policy: nil) do
      get user_google_oauth2_omniauth_callback_path
      assert_redirected_to new_google_region_path
      assert_no_difference "User.count" do
        post google_region_path, params: {user: {usage_region: "US", nickname: "Gate"}, accepted_policy_version: POLICY}
      end
      assert_redirected_to new_user_session_path
    end
  end

  private

  def google_auth
    OmniAuth::AuthHash.new(provider: "google_oauth2", uid: "gate-google-subject",
      info: {email: "gate-google@example.com"},
      extra: {id_info: {sub: "gate-google-subject", email: "gate-google@example.com", email_verified: true}})
  end
end
