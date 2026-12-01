require "test_helper"

# The web sign-in form asks only for email and password. A verification code is requested on a
# separate page, and only after a correct password for an account with two-factor authentication on.
class WebTwoFactorSignInTest < ActionDispatch::IntegrationTest
  PASSWORD = "Sunny-Studio-Code-71!"

  setup do
    skip "two-factor authentication is not configured in this environment" unless two_factor_authentication_enabled?
    @plain = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD)
    @guarded = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD,
      otp_secret: User.generate_otp_secret, otp_required_for_login: true)
  end

  def sign_in_with(user, password: PASSWORD, headers: {})
    post user_session_path, params: {user: {email: user.email, password: password, remember_me: "0"}}, headers: headers
  end

  def submit_code(code)
    post users_two_factor_sign_in_path, params: {user: {otp_attempt: code}}
  end

  test "the sign-in page shows no verification code field in any locale" do
    I18n.available_locales.each do |locale|
      get new_user_session_path(locale: locale)
      assert_response :success
      assert_select "input[name='user[otp_attempt]']", count: 0
      assert_select "input[autocomplete='one-time-code']", count: 0
      assert_no_match(/if enabled|如已启用|如已啓用|設定している場合|활성화한 경우|si está activado/, response.body)
    end
  end

  test "an account without two-factor signs in with email and password only" do
    sign_in_with(@plain)
    assert_redirected_to finance_dashboard_path
    assert_nil session[:pending_two_factor]
  end

  test "a correct password for a two-factor account opens the separate code step without signing in" do
    sign_in_with(@guarded)
    assert_redirected_to users_two_factor_sign_in_path
    get finance_dashboard_path
    assert_redirected_to new_user_session_path

    sign_in_with(@guarded)
    follow_redirect!
    assert_response :success
    assert_select "input[name='user[otp_attempt]'][autocomplete='one-time-code']", count: 1
    assert_select "input[type=password]", count: 0
    assert_select "h1", text: I18n.t("billie.auth.two_factor_title")
  end

  test "the interaction script is sent to the code step as JSON" do
    sign_in_with(@guarded, headers: {"X-Billie-Interaction" => "sign-in"})
    assert_equal({"destination" => users_two_factor_sign_in_path}, response.parsed_body)
  end

  test "a valid code completes sign-in, and the code cannot be reused" do
    sign_in_with(@guarded)
    code = @guarded.otp.now
    assert_difference -> { @guarded.reload.sign_in_count }, 1 do
      submit_code(code)
    end
    assert_redirected_to finance_dashboard_path
    assert_nil session[:pending_two_factor]

    delete destroy_user_session_path
    sign_in_with(@guarded)
    submit_code(code)
    assert_response :unprocessable_entity
  end

  test "a wrong password never reaches the code step" do
    sign_in_with(@guarded, password: "wrong-password")
    assert_response :unprocessable_entity
    assert_nil session[:pending_two_factor]
    get users_two_factor_sign_in_path
    assert_redirected_to new_user_session_path
  end

  test "a wrong code stays on the code step and counts toward lockout" do
    sign_in_with(@guarded)
    assert_difference -> { @guarded.reload.failed_attempts }, 1 do
      submit_code("000000")
    end
    assert_response :unprocessable_entity
    assert_select "#two-factor-feedback", text: /#{Regexp.escape(I18n.t("billie.auth.two_factor_invalid"))}/
    get finance_dashboard_path
    assert_redirected_to new_user_session_path
  end

  test "repeated wrong codes lock the account and end the step" do
    @guarded.update_columns(failed_attempts: User.maximum_attempts - 1)
    sign_in_with(@guarded)
    submit_code("000000")
    assert_redirected_to new_user_session_path
    assert @guarded.reload.access_locked?
    submit_code(@guarded.otp.now)
    assert_redirected_to new_user_session_path
    get finance_dashboard_path
    assert_redirected_to new_user_session_path
  end

  test "a lockout still answers normally when the unlock email cannot be delivered" do
    sign_in_with(@guarded)
    assert_redirected_to users_two_factor_sign_in_path
    @guarded.update_columns(failed_attempts: User.maximum_attempts - 1)
    ActionMailer::Base.singleton_class.alias_method :billie_test_deliver_mail, :deliver_mail
    ActionMailer::Base.define_singleton_method(:deliver_mail) { |*| raise BilliePostmarkDelivery::Error, "down" }
    begin
      submit_code("000000")
    ensure
      ActionMailer::Base.singleton_class.alias_method :deliver_mail, :billie_test_deliver_mail
      ActionMailer::Base.singleton_class.remove_method :billie_test_deliver_mail
    end
    assert_redirected_to new_user_session_path
    assert_equal I18n.t("devise.failure.locked"), flash[:alert]
    assert @guarded.reload.access_locked?
    assert @guarded.unlock_token.present?, "the lock (and its unlock token) is saved before the email"
  end

  test "the code step expires" do
    sign_in_with(@guarded)
    travel 6.minutes do
      submit_code(@guarded.otp.now)
      assert_redirected_to new_user_session_path
    end
  end

  test "a password change ends a pending code step" do
    sign_in_with(@guarded)
    @guarded.update!(password: "Another-Sunny-Pass-72!", password_confirmation: "Another-Sunny-Pass-72!")
    submit_code(@guarded.otp.now)
    assert_redirected_to new_user_session_path
  end

  test "the code step is unreachable without a password first" do
    submit_code(@guarded.otp.now)
    assert_redirected_to new_user_session_path
    get finance_dashboard_path
    assert_redirected_to new_user_session_path
  end

  # A deployment without encryption keys has no Devise two-factor strategy. It must refuse an account that
  # requires a code instead of signing it in with the password alone (found on Development Cloud Run, 2026-12-01).
  # A deployment without encryption keys: the controllers see two-factor as unavailable, and Devise
  # authenticates with the password alone (Bullet Train then loads :database_authenticatable instead of
  # :two_factor_authenticatable), so any read of current_user with the posted password signs the person in.
  def without_two_factor_support
    controllers = [SessionsController, ClientApi::V1::SessionsController]
    controllers.each { |c| c.class_eval { private def two_factor_authentication_enabled? = false } }
    strategy = Devise::Strategies::TwoFactorAuthenticatable
    strategy.class_eval do
      alias_method :billie_test_authenticate!, :authenticate!
      def authenticate! = Devise::Strategies::DatabaseAuthenticatable.instance_method(:authenticate!).bind_call(self)
    end
    yield
  ensure
    controllers.each { |c| c.class_eval { remove_method :two_factor_authentication_enabled? } }
    strategy.class_eval do
      alias_method :authenticate!, :billie_test_authenticate!
      remove_method :billie_test_authenticate!
    end
  end

  test "where two-factor cannot be verified, a two-factor account is refused on the web, never signed in" do
    without_two_factor_support do
      sign_in_with(@guarded)
      assert_response :unprocessable_entity
      assert_includes response.body, I18n.t("billie.auth.two_factor_unavailable")
      assert_nil session[:pending_two_factor]
      assert_nil session["warden.user.user.key"], "the refused request must not leave a signed-in session"
      get finance_dashboard_path
      assert_redirected_to new_user_session_path

      get users_two_factor_sign_in_path
      assert_redirected_to new_user_session_path

      # A wrong password still gets the ordinary Devise answer, not a hint that the account uses two-factor.
      sign_in_with(@guarded, password: "wrong-#{PASSWORD}")
      assert_not_includes response.body, I18n.t("billie.auth.two_factor_unavailable")

      # Accounts without two-factor are unaffected.
      sign_in_with(@plain)
      assert_redirected_to finance_dashboard_path
    end
  end

  test "where two-factor cannot be verified, the app API refuses a two-factor account without a 500" do
    without_two_factor_support do
      [nil, "123456"].each do |code|
        post "/api/client/v1/session", params: {email: @guarded.email, password: PASSWORD, otp_attempt: code}.compact, as: :json
        assert_response :service_unavailable
        assert_equal "two_factor_unavailable", response.parsed_body["error"]
      end
      post "/api/client/v1/session", params: {email: @plain.email, password: PASSWORD}, as: :json
      assert_response :created
    end
  end
end
