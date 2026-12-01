require "test_helper"
require_relative "../support/billie_method_stub"

# Informational security notices (Users::SecurityNotifications, AccountSecurityNotice), end to end through the
# production Postmark delivery with HTTP stubbed. None of them requires two-factor or can fail a sign-in.
class AccountSecurityNotificationsTest < ActionDispatch::IntegrationTest
  include BillieMethodStub
  include Devise::Test::IntegrationHelpers

  PRODUCTION_BASE_URL = "https://api.billieweather.com"
  PASSWORD = "notice-test-passphrase-5521"
  MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

  class HttpDouble
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries
    attr_reader :payloads

    def initialize(fail: false)
      @fail = fail
      @payloads = []
    end

    def request(request)
      raise Errno::ECONNREFUSED if @fail

      @payloads << JSON.parse(request.body)
      response = Net::HTTPOK.new("1.1", "200", "OK")
      response.define_singleton_method(:body) { JSON.generate("ErrorCode" => 0, "MessageID" => "accepted-message") }
      response
    end
  end

  setup do
    @mailers = [ActionMailer::Base, *ActionMailer::Base.descendants]
    @original = @mailers.index_with { |mailer| %i[delivery_method postmark_settings default_url_options].index_with { |key| mailer.public_send(key) } }
    @mailers.each do |mailer|
      mailer.delivery_method = :postmark
      mailer.postmark_settings = {api_token: "test-postmark-token", from: "noreply@billieweather.com"}
      mailer.default_url_options = {host: "api.billieweather.com", protocol: "https"}
    end
    @http = HttpDouble.new
    @user = create(:two_factor_user, email: "reader@example.com", nickname: "Rainy", password: PASSWORD, password_confirmation: PASSWORD, otp_required_for_login: false)
  end

  teardown do
    @original.each { |mailer, values| values.each { |key, value| mailer.public_send(:"#{key}=", value) } }
  end

  test "turning two-step verification on, then off, sends one informational notice each" do
    with_postmark { @user.update!(otp_required_for_login: true) }
    assert_notice @http.payloads.sole, "two_factor_enabled", "Two-step verification is on for your BillieWeather account"

    with_postmark { @user.update!(otp_required_for_login: false, otp_secret: nil) }
    assert_equal 2, @http.payloads.length
    assert_notice @http.payloads.last, "two_factor_disabled", "Two-step verification was turned off for your BillieWeather account"
  end

  test "the account page's two-step flow notifies on verify and on removal, never while setting up" do
    sign_in @user
    with_postmark { get finance_dashboard_path }
    @http.payloads.clear # the test sign-in counts as a new browser
    with_postmark { post account_two_factor_path }
    assert_empty @http.payloads, "generating a secret and codes before verification is not a change yet"

    with_postmark { post verify_account_two_factor_path, params: {user: {otp_attempt: @user.reload.otp.now}} }
    assert @user.reload.otp_required_for_login
    assert_equal ["two_factor_enabled"], @http.payloads.pluck("Tag")

    with_postmark { delete account_two_factor_path }
    assert_equal %w[two_factor_enabled two_factor_disabled], @http.payloads.pluck("Tag")
  end

  test "new recovery codes are announced without the codes; using one code is not" do
    @user.update_columns(otp_required_for_login: true)
    codes = nil
    with_postmark do
      codes = @user.generate_otp_backup_codes!
      @user.save!
    end
    payload = @http.payloads.sole
    assert_notice payload, "recovery_codes_regenerated", "New recovery codes were created for your BillieWeather account"
    codes.each { |code| refute_includes payload.to_json, code }

    with_postmark { assert @user.reload.invalidate_otp_backup_code!(codes.first) }
    assert_equal 1, @http.payloads.length
  end

  test "connecting Google sign-in is announced" do
    with_postmark { @user.update!(google_uid: "google-subject-123") }
    payload = @http.payloads.sole
    assert_notice payload, "google_linked", "Google sign-in was connected to your BillieWeather account"
    refute_includes payload.to_json, "google-subject-123"
  end

  test "a sign-in from a new browser is announced once, with approximate details and no IP" do
    with_postmark { password_sign_in(country: "JP") }
    assert_redirected_to finance_dashboard_path
    payload = @http.payloads.sole
    assert_notice payload, "new_sign_in", "New sign-in to your BillieWeather account"
    assert_includes payload.fetch("TextBody"), "Device: Chrome on macOS"
    assert_includes payload.fetch("TextBody"), "Approximate location: Japan"
    refute_includes payload.to_json, "127.0.0.1"

    delete destroy_user_session_path
    with_postmark { password_sign_in(country: "JP") }
    assert_equal 1, @http.payloads.length, "the same browser is not new the second time"
  end

  test "the first sign-in of a new account is not a new-sign-in alert" do
    @user.update_columns(sign_in_count: 0, current_sign_in_at: nil, last_sign_in_at: nil)
    with_postmark { password_sign_in }
    assert_redirected_to finance_dashboard_path
    assert_empty @http.payloads
  end

  test "a password reset sends one password-changed notice and no new-sign-in alert" do
    raw = @user.send(:set_reset_password_token)
    with_postmark do
      put user_password_path, params: {user: {reset_password_token: raw, password: "a-new-passphrase-8812", password_confirmation: "a-new-passphrase-8812"}},
        headers: {"User-Agent" => MAC_CHROME}
    end
    assert_equal ["password_change"], @http.payloads.pluck("Tag")
  end

  test "sign-in still works when the email service is down, and the failure is logged without details" do
    @http = HttpDouble.new(fail: true)
    output = StringIO.new
    logger = ActiveSupport::Logger.new(output, level: :info)
    Rails.logger.broadcast_to(logger)
    with_postmark { password_sign_in }
    assert_redirected_to finance_dashboard_path
    follow_redirect!
    assert_response :success
    assert_includes output.string, "Account security notice new_sign_in was not sent (BilliePostmarkDelivery::Error)."
    refute_includes output.string, "test-postmark-token"
  ensure
    Rails.logger.stop_broadcasting_to(logger) if logger
  end

  test "Japanese notices use Japanese copy" do
    with_postmark { I18n.with_locale(:ja) { @user.update!(otp_required_for_login: true) } }
    assert_equal "BillieWeather アカウントの2段階認証がオンになりました", @http.payloads.sole.fetch("Subject")
    assert_includes @http.payloads.sole.fetch("TextBody"), "Rainyさん"
  end

  private

  def with_postmark(&)
    stub_method(Net::HTTP, :new, @http, &)
  end

  def password_sign_in(country: nil)
    headers = {"User-Agent" => MAC_CHROME}
    headers["CF-IPCountry"] = country if country
    post user_session_path, params: {user: {email: @user.email, password: PASSWORD}}, headers: headers
  end

  def assert_notice(payload, tag, subject)
    assert_equal "BillieWeather <noreply@billieweather.com>", payload.fetch("From")
    assert_equal "Rainy <reader@example.com>", payload.fetch("To")
    assert_equal subject, payload.fetch("Subject")
    assert_equal tag, payload.fetch("Tag")
    assert_equal "outbound", payload.fetch("MessageStream")
    assert_equal false, payload.fetch("TrackOpens")
    assert_equal "None", payload.fetch("TrackLinks")
    html = payload.fetch("HtmlBody")
    text = payload.fetch("TextBody")
    assert_includes html, "@media (prefers-color-scheme: dark)"
    assert_includes html, 'class="bw-notice"'
    assert_match(/<div class="bw-preheader"[^>]*>[^<]+</, html)
    # The only image is the shared brand mark (one URL for every recipient, no tracking).
    images = html.scan(/<img\b[^>]*>/i)
    assert_equal 1, images.size, "only the brand mark"
    assert_includes images.first, %(src="#{BillieEmailHelper::BRAND_MARK_URL}")
    assert_includes text, "#{PRODUCTION_BASE_URL}/users/password/new"
    assert_includes text, "support@billieweather.com"
    (text.scan(%r{https?://[^\s"<]+}) + html.scan(/href="(https?:[^"]+)"/).flatten).each do |link|
      assert link.start_with?("#{PRODUCTION_BASE_URL}/"), "#{link} uses the production host"
    end
    refute_match(/translation[ _]missing/i, html + text)
  end
end
