require "application_system_test_case"

class AuthenticationSystemTest < ApplicationSystemTestCase
  device_test "visitors can create an account, log in, and reset their password" do
    be_invited_to_sign_up
    new_registration_page_for(display_details)

    # Required fields are validated by the browser before the form is submitted.
    click_button "Create account"
    assert_selector "#user_nickname:invalid"
    assert_current_path new_user_registration_path

    fill_registration_form(first_name: "Testy", last_name: "McTesterson", email: "andrew.culver@gmail.com",
      password_confirmation: another_example_password)
    click_button "Create account"
    assert_current_path user_registration_path
    assert_selector "[role='alert']", text: "doesn't match Password"

    fill_in "user_password", with: example_password
    fill_in "user_password_confirmation", with: example_password
    click_button "Create account"
    assert_current_path finance_dashboard_path
    assert_selector ".bw-account-trigger", text: "Testy"

    user = User.find_by!(email: "andrew.culver@gmail.com")
    assert_equal "Testy", user.nickname
    assert_equal "US", user.usage_region
    sign_out_for(display_details)

    be_invited_to_sign_up
    new_registration_page_for(display_details)
    fill_registration_form(first_name: "Testy", last_name: "McTesterson", email: user.email)
    click_button "Create account"
    assert_current_path user_registration_path
    assert_selector "[role='alert']", text: "Email address has already been taken"

    within ".bw-auth-switch" do
      click_link "Log in"
    end
    assert_selector "h1", text: "Welcome to BillieWeather", exact_text: true

    visit root_path
    new_session_page_for(display_details)
    fill_in "user_email", with: user.email
    fill_in "user_password", with: "notpassword1234"
    check "Keep me signed in"
    click_button "Log in"
    assert_current_path new_user_session_path
    assert_selector "[role='alert']", text: "Incorrect email or password. Please try again."

    fill_in "user_email", with: user.email
    fill_in "user_password", with: example_password
    click_button "Log in"
    assert_current_path finance_dashboard_path
    assert_selector ".bw-account-trigger", text: user.email
    sign_out_for(display_details)

    new_session_page_for(display_details)
    click_link "Forgot your password?"
    assert_selector "h1", text: "Reset your password", exact_text: true

    click_button "Send reset link"
    assert_selector "#user_email:invalid"

    # Devise paranoid mode: an unknown address gets the same answer as a real one, so the form does not reveal
    # which addresses have an account.
    paranoid_notice = "If your email address exists in our database, you will receive a password recovery link"
    fill_in "user_email", with: "not.andrew.culver@gmail.com"
    click_button "Send reset link"
    assert_text paranoid_notice
    assert_no_text "not found"

    click_link "Forgot your password?"
    perform_enqueued_jobs do
      clear_emails
      fill_in "user_email", with: user.email
      click_button "Send reset link"
      assert_text paranoid_notice
    end

    open_email user.email
    current_email.click_link "Choose a new password"
    assert_selector "h1", text: "Choose a new password", exact_text: true
    reset_url = current_url

    visit edit_user_password_path(reset_password_token: "invalid-token")
    fill_in "user_password", with: another_example_password
    fill_in "user_password_confirmation", with: another_example_password
    click_button "Update password"
    assert_current_path user_password_path
    assert_selector "[role='alert']", text: "Reset password token is invalid"

    visit reset_url
    fill_in "user_password", with: another_example_password
    fill_in "user_password_confirmation", with: example_password
    click_button "Update password"
    assert_current_path user_password_path
    assert_selector "[role='alert']", text: "doesn't match Password"

    fill_in "user_password", with: another_example_password
    fill_in "user_password_confirmation", with: another_example_password
    click_button "Update password"
    assert_current_path finance_dashboard_path
    assert user.reload.valid_password?(another_example_password)
    sign_out_for(display_details)
  end
end
