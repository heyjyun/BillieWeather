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
end
