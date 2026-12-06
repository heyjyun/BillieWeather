require "test_helper"
require_relative "../support/billie_method_stub"

class AccountSettingsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub

  PASSWORD = "Gr33nCloud!Rain&2026"
  NEW_PASSWORD = "Bl8eSky!Snow&2027"

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US", first_name: nil, last_name: nil)
  end

  test "sign up asks for a required nickname instead of a legal name" do
    get new_user_registration_path
    assert_response :success
    assert_select "input[name='user[first_name]']", count: 0
    assert_select "input[name='user[last_name]']", count: 0
    assert_select "input[name='user[nickname]'][required]"

    assert_difference "User.count", 1 do
      post user_registration_path, params: {user: {email: "nickname-signup@example.com", nickname: "Rainy", usage_region: "US",
                                                   first_name: "Legal", last_name: "Name", password: PASSWORD, password_confirmation: PASSWORD}}
    end
    user = User.find_by!(email: "nickname-signup@example.com")
    assert_equal "Rainy", user.nickname
    assert_nil user.first_name
    assert_nil user.last_name
  end

  test "the privacy promise lives on the home page, not inside the app" do
    {"en" => "Billie protects your privacy — just a nickname, no legal name", "zh-CN" => "Billie保护个人信息，不用留真实姓名"}.each do |locale, promise|
      get billie_home_path, params: {locale: locale}
      assert_response :success
      assert_select ".bw-hero-details span", text: promise
    end
    sign_in @user
    get finance_settings_category_path("account"), params: {locale: "en"}
    assert_select "#settings-profile p", count: 0
    refute_includes response.body, "legal name"
  end

  test "settings page offers nickname, password and searchable region sections" do
    sign_in @user
    get finance_settings_category_path("account")
    assert_response :success
    assert_select "#settings-profile input[name='user[nickname]']"
    assert_select "#settings-password input[name='user[current_password]'][required]"
    assert_select "#settings-password input[name='user[password]'][required]"
    assert_select "#settings-region [data-searchable-select='region']" do
      assert_select "input[type='search'][aria-controls='user_usage_region_matches'] + select#user_usage_region"
      assert_select "input[name]", count: 0
      assert_select "#user_usage_region_matches[role='listbox']"
    end
    assert_select "#settings-region select#user_usage_region option[value='JP'][data-search*='Japan'][data-search*='JP']"
    assert_select "script[src^='/billie.js']"
    # A saved region wins over the Global Citizen default.
    assert_select "select#user_usage_region option[selected]", count: 1
    assert_select "select#user_usage_region option[value='US'][selected]"
  end

  test "Settings About links the published policies on the public website in every language" do
    sign_in @user
    {"en" => "Privacy Policy", "es" => "Política de privacidad", "ja" => "プライバシーポリシー", "ko" => "개인정보 처리방침",
     "zh-CN" => "隐私政策", "zh-TW" => "隱私權政策"}.each do |locale, privacy|
      get finance_settings_category_path("account"), params: {locale: locale}
      assert_response :success
      assert_select "#settings-about a[href='https://billieweather.com/privacy'][rel='noopener']", text: privacy
      assert_select "#settings-about a[href='https://billieweather.com/terms'][rel='noopener']", count: 1
    end
  end

  test "region search terms include the English name in every language" do
    sign_in @user
    get finance_settings_category_path("account"), params: {locale: "zh-CN"}
    assert_select "select#user_usage_region option[value='JP'][data-search*='日本'][data-search*='Japan']"
    assert_select "select#user_usage_region option[value='CN'][data-search*='中国大陆'][data-search*='中國大陸']"
  end

  test "nickname can be changed and shown in the sidebar" do
    sign_in @user
    patch nickname_finance_settings_path, params: {user: {nickname: " Billie Fan "}}
    assert_redirected_to finance_settings_category_path("account", anchor: "settings-profile")
    assert_equal "Billie Fan", @user.reload.nickname
    follow_redirect!
    assert_select ".bw-account-trigger strong", text: "Billie Fan" # Multi-Account 1.0 selector

    patch nickname_finance_settings_path, params: {user: {nickname: "x" * 41}}
    assert_response :unprocessable_entity
    assert_select "#settings-profile [role='alert']"
    assert_equal "Billie Fan", @user.reload.nickname

    # A nickname can't be cleared, and only the nickname is ever read from this form.
    patch nickname_finance_settings_path, params: {user: {nickname: "", email: "hijack@example.com", usage_region: "DE"}}
    assert_response :unprocessable_entity
    patch nickname_finance_settings_path, params: {user: {nickname: "Sky", email: "hijack@example.com", usage_region: "DE"}}
    assert_redirected_to finance_settings_category_path("account", anchor: "settings-profile")
    @user.reload
    assert_equal "Sky", @user.nickname
    assert_equal "US", @user.usage_region
    refute_equal "hijack@example.com", @user.email
  end

  test "changing the password requires the current password and keeps the user signed in" do
    sign_in @user
    patch password_finance_settings_path, params: {user: {current_password: "wrong-password", password: NEW_PASSWORD, password_confirmation: NEW_PASSWORD}}
    assert_response :unprocessable_entity
    assert_select "#settings-password [role='alert']"
    assert @user.reload.valid_password?(PASSWORD)

    patch password_finance_settings_path, params: {user: {current_password: PASSWORD, password: NEW_PASSWORD, password_confirmation: "different"}}
    assert_response :unprocessable_entity
    assert @user.reload.valid_password?(PASSWORD)

    patch password_finance_settings_path, params: {user: {current_password: PASSWORD, password: "", password_confirmation: ""}}
    assert_response :unprocessable_entity
    assert @user.reload.valid_password?(PASSWORD)

    patch password_finance_settings_path, params: {user: {current_password: PASSWORD, password: NEW_PASSWORD, password_confirmation: NEW_PASSWORD}}
    assert_redirected_to finance_settings_category_path("account", anchor: "settings-password")
    assert @user.reload.valid_password?(NEW_PASSWORD)
    get finance_dashboard_path
    assert_response :success

    delete destroy_user_session_path
    post user_session_path, params: {user: {email: @user.email, password: NEW_PASSWORD}}
    assert_redirected_to finance_dashboard_path
  end

  test "a password change whose notification email fails keeps the old password and explains why" do
    sign_in @user
    stub_method(DeviseMailer, :password_change, ->(*) { raise BilliePostmarkDelivery::Error, "synthetic outage" }) do
      patch password_finance_settings_path, params: {user: {current_password: PASSWORD, password: NEW_PASSWORD, password_confirmation: NEW_PASSWORD}}
    end
    assert_response :unprocessable_entity
    assert_select "#settings-password [role='alert']", text: I18n.t("billie.account.password_change_failed")
    assert @user.reload.valid_password?(PASSWORD)
  end

  test "Google accounts can request a link to choose their own password" do
    get finance_settings_category_path("account")
    assert_redirected_to new_user_session_path
    post password_reset_finance_settings_path
    assert_redirected_to new_user_session_path

    sign_in @user
    get finance_settings_category_path("account")
    assert_select "#settings-password form[action='#{password_reset_finance_settings_path}']", count: 0

    @user.update!(google_uid: "google-settings-subject")
    get finance_settings_category_path("account")
    assert_select "#settings-password form[action='#{password_reset_finance_settings_path}']"
    assert_emails 1 do
      post password_reset_finance_settings_path
    end
    assert_redirected_to finance_settings_category_path("account", anchor: "settings-password")
    assert @user.reload.reset_password_token.present?
  end

  test "settings actions require sign in" do
    patch nickname_finance_settings_path, params: {user: {nickname: "Nope"}}
    assert_redirected_to new_user_session_path
    patch password_finance_settings_path, params: {user: {current_password: PASSWORD, password: NEW_PASSWORD, password_confirmation: NEW_PASSWORD}}
    assert_redirected_to new_user_session_path
    assert @user.reload.valid_password?(PASSWORD)
  end
end
