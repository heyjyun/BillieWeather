require "test_helper"

# Production website sign-up would create an account without proving the mailbox (no :confirmable), so it
# is closed there; the app registers through the Identity service, which requires an emailed code.
class WebSignUpVerificationTest < ActionDispatch::IntegrationTest
  PASSWORD = "Gr33nCloud!Rain&2026"

  def with_production_rules
    original = RegistrationsController.method(:web_sign_up_open?)
    RegistrationsController.define_singleton_method(:web_sign_up_open?) { |*| false }
    yield
  ensure
    RegistrationsController.define_singleton_method(:web_sign_up_open?, original)
  end

  test "production closes the unverified website sign-up form and its submission" do
    with_production_rules do
      get new_user_registration_path
      assert_redirected_to new_user_session_path
      assert_no_difference "User.count" do
        post user_registration_path, params: {user: {email: "unverified-web@example.com", nickname: "Rainy", usage_region: "US",
                                                     password: PASSWORD, password_confirmation: PASSWORD}}
      end
      assert_redirected_to new_user_session_path
      assert_response :see_other
    end
  end

  test "only production closes it" do
    assert RegistrationsController.web_sign_up_open?("development")
    assert RegistrationsController.web_sign_up_open?("test")
    assert_not RegistrationsController.web_sign_up_open?("production")
  end
end
