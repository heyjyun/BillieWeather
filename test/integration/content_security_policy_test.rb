require "test_helper"

# PWA-059: what the website enforces, and the strict policy it only reports on (lib/billie_csp_report_only.rb).
class ContentSecurityPolicyTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  def directives(header)
    response.headers[header].to_s.split(";").to_h { |part| part.strip.split(" ", 2) }
  end

  def assert_policies
    assert_equal({"object-src" => "'none'", "base-uri" => "'self'", "frame-ancestors" => "'self'"}, directives("Content-Security-Policy"))
    reported = directives("Content-Security-Policy-Report-Only")
    assert_equal "'self'", reported["default-src"]
    assert_equal "'self' https://accounts.google.com/gsi/client", reported["script-src"]
    assert_equal "'self' https://accounts.google.com/gsi/style", reported["style-src"]
    assert_equal "'self' https://accounts.google.com/gsi/ #{IdentitySignUp.public_url}", reported["connect-src"]
    assert_equal "'self' https://accounts.google.com/gsi/", reported["frame-src"]
    assert_equal "'self' https://accounts.google.com", reported["form-action"]
    assert_equal "'none'", reported["object-src"]
    assert_equal "'self'", reported["base-uri"]
    assert_equal "'self'", reported["frame-ancestors"]
    assert_equal "/csp-reports", reported["report-uri"]
    assert_no_match(/unsafe-inline|unsafe-eval|\*/, response.headers["Content-Security-Policy-Report-Only"])
  end

  test "the sign-in, sign-up and home pages carry both policies and nothing new is enforced on them" do
    ["/users/sign_in", "/users/sign_up", "/"].each do |path|
      get path
      follow_redirect! while response.redirect?
      assert_response :success, path
      assert_policies
    end
  end

  test "a signed-in page carries both policies" do
    user = create(:onboarded_user, email: "csp@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    post "/users/sign_in", params: {user: {email: user.email, password: PASSWORD}}
    get "/account/teams/#{user.current_team.id}"
    assert_response :success
    assert_policies
  end

  test "the scripts and styles of the sign-in page are same-origin files or Google's client, as the strict policy expects" do
    get "/users/sign_in"
    assert_response :success
    page = Nokogiri::HTML(response.body)
    sources = page.css("script[src]").map { |node| node["src"] }
    assert sources.any?, "the page loads scripts"
    foreign = sources.reject { |src| src.start_with?("/") && !src.start_with?("//") }
    assert_empty foreign - ["https://accounts.google.com/gsi/client"]
  end

  test "a JSON response carries no report-only policy" do
    get "/up/schema"
    assert_nil response.headers["Content-Security-Policy-Report-Only"]
  end

  test "a violation report is accepted without a session or CSRF token and logged without query strings" do
    log = StringIO.new
    previous = Rails.logger
    Rails.logger = ActiveSupport::Logger.new(log)
    forgery = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    report = {"csp-report" => {"effective-directive" => "script-src-elem", "blocked-uri" => "https://evil.example/x.js?k=secret-1",
                               "document-uri" => "https://app.example/users/password/edit?reset_password_token=secret-2#frag",
                               "source-file" => "https://app.example/assets/app.js?v=secret-3", "line-number" => 12}}
    post "/csp-reports", params: report.to_json, headers: {"CONTENT_TYPE" => "application/csp-report"}
    assert_response :no_content
    assert_includes log.string, "[csp-report] directive=script-src-elem blocked=https://evil.example/x.js " \
      "page=https://app.example/users/password/edit source=https://app.example/assets/app.js:12"
    assert_no_match(/secret-|frag/, log.string)
  ensure
    Rails.logger = previous
    ActionController::Base.allow_forgery_protection = forgery
  end
end
