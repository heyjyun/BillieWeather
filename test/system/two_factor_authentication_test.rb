require "application_system_test_case"

# The sign-in form asks only for email and password; an account with two-factor authentication on
# continues to a separate verification-code page.
class TwoFactorAuthentication < ApplicationSystemTestCase
  if two_factor_authentication_enabled?
    setup do
      @jane = FactoryBot.create :two_factor_user, first_name: "Jane", last_name: "Smith"
      @john = FactoryBot.create :user, first_name: "John", last_name: "Smith"
    end

    def enter_password(user)
      visit new_user_session_path
      assert_selector "h1", text: "Welcome to BillieWeather", exact_text: true
      assert_no_field "Authentication code"
      assert_no_text "if enabled"
      fill_in "user_email", with: user.email
      fill_in "user_password", with: user.password
      click_button "Log in"
    end

    device_test "a user can log in with a valid OTP on the separate code step" do
      enter_password(@jane)

      assert_selector "h1", text: "Enter your verification code"
      assert_current_path users_two_factor_sign_in_path
      fill_in "Authentication code", with: @jane.otp.now
      click_button "Verify"

      assert_current_path finance_dashboard_path
    end

    device_test "a user cannot log in with an invalid OTP" do
      enter_password(@jane)

      assert_selector "h1", text: "Enter your verification code"
      fill_in "Authentication code", with: "000000"
      click_button "Verify"

      assert_text "That code is not valid. Try again."
      assert_field "Authentication code", with: ""
      assert_current_path users_two_factor_sign_in_path
    end

    device_test "a user without OTP enabled logs in without any code step" do
      enter_password(@john)
      assert_current_path finance_dashboard_path
    end
  end
end
