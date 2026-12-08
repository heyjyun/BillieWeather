require "test_helper"

# /users/verify-email: the page the one-click verification email links to. Loading it changes nothing
# server-side; the token stays in the URL fragment and is posted to Identity by the page script.
class EmailVerificationPageTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  test "the page loads for anyone, is private and never cached or indexed" do
    assert_no_difference "User.count" do
      get user_email_verification_path
    end
    assert_response :success
    assert_equal "no-referrer", response.headers["Referrer-Policy"]
    assert_match "no-store", response.headers["Cache-Control"]
    assert_equal "noindex", response.headers["X-Robots-Tag"]
    assert_select "#email-verification[data-identity=?]", "http://localhost:8100"
    assert_select "script[type=module][src^='/billie-email-verification.js']"
    messages = JSON.parse(css_select("#email-verification").first["data-messages"])
    assert_equal "We sent a new link. Only the newest link works.", messages["resent"]
    assert_equal "Switch back to the tab where you started signing up to finish creating your account.", messages["return_to_tab"]
  end

  test "every recovery state is rendered with a meaningful action" do
    get user_email_verification_path
    assert_select "[data-state=checking]:not([hidden])"
    # Verifying here only proves ownership of the address; it never creates the account or signs
    # anyone in by itself (that still needs the registering tab's own explicit "Sign up" click).
    assert_select "[data-state=confirm][hidden] button[data-confirm]", "Verify email"
    assert_select "[data-state=done][hidden] h1", "You're all set!"
    {
      "expired" => "This link has expired", "invalid" => "This link isn't valid", "replaced" => "This link is no longer valid",
      "used" => "This link was already used", "taken" => "This email already has an account",
      "limited" => "Too many attempts", "unavailable" => "Something went wrong"
    }.each do |state, title|
      assert_select "[data-state=#{state}][hidden] h1", title
      assert_select "[data-state=#{state}] .bw-auth-actions a, [data-state=#{state}] .bw-auth-actions button", minimum: 1
    end
    assert_select "[data-state=taken] a[href=?]", new_user_password_path, text: "Reset password"
    assert_select "[data-state=used] a[href=?]", new_user_session_path
    assert_select "[data-state=limited] button[data-retry]"
  end

  test "a signed-in visitor can open it too" do
    sign_in create(:onboarded_user)
    get user_email_verification_path
    assert_response :success
    assert_select "#email-verification"
  end

  test "every language renders the page" do
    %w[en es ja ko zh-CN zh-TW].each do |locale|
      get user_email_verification_path(locale: locale)
      assert_response :success
      assert_no_match(/translation missing/i, response.body)
    end
  end
end
