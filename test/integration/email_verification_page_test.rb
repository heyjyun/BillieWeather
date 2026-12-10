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

  # Registration ownership (docs/architecture/email-verification.md): a link opened anywhere but the browser
  # that started the sign-up verifies nothing; the page then shows where the sign-up was started and the code
  # to type there. Identity enforces this; these assertions cover what the page must be able to say.
  test "the page can show the code, the device and time of this sign-up, and the other sign-ups for the address" do
    get user_email_verification_path
    assert_select "[data-state=code][hidden] h1", "Finish where you started"
    assert_select "[data-state=code] [data-code][aria-label=?]", "Verification code"
    assert_select "[data-state=code] [data-code-started]"
    assert_select "[data-state=code] [data-code-others][hidden] [data-code-others-list]"
    assert_select "[data-state=code] [data-code-others] strong", "Other sign-ups waiting for this address"
    assert_select "[data-state=code] .bw-auth-hint", text: /Never give the code to anyone/
    assert_select "[data-state=code] .bw-auth-hint", text: /Update BillieWeather, or create your account on this website/
    # Nothing on this state can finish, resend or verify a registration.
    assert_select "[data-state=code] button, [data-state=code] a, [data-state=code] input", 0
    messages = JSON.parse(css_select("#email-verification").first["data-messages"])
    assert_equal "This sign-up was started from {device} on {time}.", messages["started"]
    assert_equal "This sign-up was started on {time}.", messages["started_unknown"]
    assert_equal "{app} on {os}", messages["device_on"]
    assert_equal "the BillieWeather app", messages["device_app"]
    assert_equal "a web browser", messages["device_browser"]
  end

  test "the page script sends the registration secret only with the link token and never treats a link as proof elsewhere" do
    script = Rails.root.join("public/billie-email-verification.js").read
    assert_includes script, "{token, registration_id: pending.id, registration_secret: pending.secret} : {token}"
    assert_includes script, 'result.data.status === "code_required"'
    assert_no_match(/innerHTML|insertAdjacentHTML/, script, "device labels and codes are written as text")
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
