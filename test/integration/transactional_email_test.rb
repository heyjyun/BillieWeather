require "test_helper"
require_relative "../support/billie_method_stub"

# Every account email, end to end through the production delivery method (BilliePostmarkDelivery) with the
# HTTP transport stubbed: nothing reaches Postmark. Links use the production BASE_URL.
class TransactionalEmailTest < ActionDispatch::IntegrationTest
  include BillieMethodStub

  PRODUCTION_BASE_URL = "https://api.billieweather.com"
  SENDER = "BillieWeather <noreply@billieweather.com>"
  NEW_PASSWORD = "a-brand-new-passphrase-9431"

  class HttpDouble
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries
    attr_reader :payloads

    def initialize
      @payloads = []
    end

    def request(request)
      @payloads << JSON.parse(request.body)
      response = Net::HTTPOK.new("1.1", "200", "OK")
      response.define_singleton_method(:body) { JSON.generate("ErrorCode" => 0, "MessageID" => "accepted-message") }
      response
    end
  end

  setup do
    # Some tests set a delivery method on one mailer class; production uses one for all, so set every class.
    @mailers = [ActionMailer::Base, *ActionMailer::Base.descendants]
    @original_mailer = @mailers.index_with { |mailer| %i[delivery_method postmark_settings default_url_options].index_with { |key| mailer.public_send(key) } }
    original_base_url = ENV["BASE_URL"]
    ENV["BASE_URL"] = PRODUCTION_BASE_URL
    production_url_options = default_url_options_from_base_url
    original_base_url.nil? ? ENV.delete("BASE_URL") : ENV["BASE_URL"] = original_base_url

    # Production: MAIL_FROM is the bare verified address; the delivery adds the display name.
    @mailers.each do |mailer|
      mailer.delivery_method = :postmark
      mailer.postmark_settings = {api_token: "test-postmark-token", from: "noreply@billieweather.com"}
      mailer.default_url_options = production_url_options
    end
    @http = HttpDouble.new
    @user = create(:onboarded_user, email: "reader@example.com", nickname: "Rainy")
  end

  teardown do
    @original_mailer.each { |mailer, values| values.each { |key, value| mailer.public_send(:"#{key}=", value) } }
  end

  test "password reset request and the password-changed notice go out through Postmark without logging tokens" do
    log = capture_info_log do
      with_postmark do
        post user_password_path, params: {user: {email: "reader@example.com"}}
      end
      reset = @http.payloads.sole
      assert_account_email reset, subject: "Reset your BillieWeather password", tag: "reset_password_instructions"
      link = reset.fetch("TextBody")[%r{#{Regexp.escape(PRODUCTION_BASE_URL)}/users/password/edit\?reset_password_token=\S+}o]
      assert link, "the reset email links to the production password page"
      assert_includes reset.fetch("HtmlBody"), %(href="#{link}")
      assert_includes reset.fetch("TextBody"), "expires in 6 hours"
      @token = Rack::Utils.parse_query(URI(link).query).fetch("reset_password_token")

      get edit_user_password_path(reset_password_token: @token)
      assert_response :success
      with_postmark do
        put user_password_path, params: {user: {reset_password_token: @token, password: NEW_PASSWORD, password_confirmation: NEW_PASSWORD}}
      end
    end

    assert_equal 2, @http.payloads.length
    notice = @http.payloads.last
    assert_account_email notice, subject: "Your BillieWeather password was changed", tag: "password_change", security_notice: true
    assert_includes notice.fetch("TextBody"), "#{PRODUCTION_BASE_URL}/users/password/new"
    refute_includes notice.fetch("TextBody"), @token
    assert @user.reload.valid_password?(NEW_PASSWORD)

    assert_includes log, "Delivered mail"
    refute_includes log, @token
    refute_includes log, NEW_PASSWORD
    refute_includes log, "test-postmark-token"
  end

  test "the email-changed notice goes to the previous address and names the new one" do
    with_postmark { @user.update!(email: "new-address@example.com") }

    payload = @http.payloads.sole
    assert_account_email payload, subject: "Your BillieWeather email address was changed", tag: "email_changed", security_notice: true
    assert_equal "Rainy <reader@example.com>", payload.fetch("To")
    assert_includes payload.fetch("TextBody"), "changed to new-address@example.com"
    assert_includes payload.fetch("HtmlBody"), "changed to new-address@example.com"
  end

  test "the unlock email links to the production unlock page" do
    log = capture_info_log { with_postmark { @user.lock_access! } }

    payload = @http.payloads.sole
    assert_account_email payload, subject: "Unlock your BillieWeather account", tag: "unlock_instructions"
    link = payload.fetch("TextBody")[%r{#{Regexp.escape(PRODUCTION_BASE_URL)}/users/unlock\?unlock_token=\S+}o]
    assert link, "the unlock email links to the production unlock page"
    assert_includes payload.fetch("HtmlBody"), %(href="#{link}")
    refute_includes log, Rack::Utils.parse_query(URI(link).query).fetch("unlock_token")
    # The wording promises an automatic unlock after an hour.
    assert_equal 1.hour, Devise.unlock_in
  end

  test "the welcome email uses the same sender, tracking settings and production links" do
    with_postmark { WelcomeMailer.with(locale: "en").welcome(@user).deliver_now }

    payload = @http.payloads.sole
    assert_account_email payload, subject: "Welcome to BillieWeather!", to: "reader@example.com", tag: "welcome"
    assert_includes payload.fetch("TextBody"), "#{PRODUCTION_BASE_URL}/app"
  end

  test "account email follows the language of the request" do
    with_postmark { I18n.with_locale(:ja) { DeviseMailer.password_change(@user).deliver_now } }

    payload = @http.payloads.sole
    assert_account_email payload, subject: "BillieWeather のパスワードが変更されました", security_notice: true
    assert_includes payload.fetch("TextBody"), "Rainyさん"
  end

  test "an account without a nickname is greeted without an email address or a guessed name" do
    @user.update_column(:nickname, nil)
    with_postmark { DeviseMailer.password_change(@user).deliver_now }

    text = @http.payloads.sole.fetch("TextBody")
    assert_includes text, "Hi there,"
    refute_includes text, "Hi reader@example.com"
  end

  test "every language has every account email message" do
    I18n.backend.eager_load!
    english = flat_keys(I18n.t("billie.account_mail", locale: :en))
    I18n.available_locales.each do |locale|
      translations = I18n.backend.translations.dig(locale, :billie, :account_mail)
      assert translations, "#{locale} has account email messages"
      assert_equal english, flat_keys(translations), "#{locale} account email messages match English"
    end
  end

  private

  def with_postmark(&)
    stub_method(Net::HTTP, :new, @http, &)
  end

  def assert_account_email(payload, subject:, to: "Rainy <reader@example.com>", tag: nil, security_notice: false)
    assert_equal SENDER, payload.fetch("From")
    assert_equal tag, payload["Tag"] if tag
    assert_equal to, payload.fetch("To")
    assert_equal subject, payload.fetch("Subject")
    assert_equal "outbound", payload.fetch("MessageStream")
    assert_equal false, payload.fetch("TrackOpens")
    assert_equal "None", payload.fetch("TrackLinks")
    text = payload.fetch("TextBody")
    html = payload.fetch("HtmlBody")
    [text, html].each do |body|
      assert body.present?
      refute_match(/localhost|example\.com\/|translation[ _]missing|Untitled Application|billieweather\.local/i, body)
      assert_includes body, "support@billieweather.com"
    end
    assert_billie_layout html, subject: subject
    assert_equal security_notice, html.include?('class="bw-notice"'), "security notice block"
    assert_includes text, "#{PRODUCTION_BASE_URL}/users/password/new" if security_notice
    links = text.scan(%r{https?://[^\s"<]+}) + html.scan(/href="(https?:[^"]+)"/).flatten
    assert links.any?
    links.each { |link| assert link.start_with?("#{PRODUCTION_BASE_URL}/"), "#{link} uses the production host" }
    assert_includes html, "BillieWeather"
    assert_nil payload["Attachments"], "no attached images"
  end

  # docs/design/TRANSACTIONAL_EMAIL.md: dark mode, no stylesheets, a hidden preheader, the subject as the document
  # title, nothing attached, and exactly one image: the static brand mark on its yellow tile (no tracking parameters).
  def assert_billie_layout(html, subject:)
    assert_includes html, '<meta name="color-scheme" content="light dark">'
    assert_includes html, "@media (prefers-color-scheme: dark)"
    assert_includes html, "[data-ogsc] .bw-card"
    assert_includes html, "<title>#{ERB::Util.html_escape(subject)}</title>"
    preheader = html[%r{<div class="bw-preheader"[^>]*>(.*?)</div>}m, 1]
    assert preheader.to_s.strip.present?, "a hidden preheader"
    images = html.scan(/<img\b[^>]*>/i)
    assert_equal 1, images.length, "only the brand mark"
    assert_includes images.sole, %(src="#{BillieEmailHelper::BRAND_MARK_URL}")
    assert_includes images.sole, 'alt=""'
    refute_match(/<link\b/i, html)
    assert_equal [BillieEmailHelper::BRAND_MARK_URL], html.scan(/src="([^"]+)"/i).flatten
    assert_includes html, BillieEmailHelper::TOKENS[:light][:header_bg]
    assert_includes html, BillieEmailHelper::TOKENS[:light][:button_bg] if html.include?("bw-btn")
  end

  def capture_info_log
    output = StringIO.new
    logger = ActiveSupport::Logger.new(output, level: :info)
    Rails.logger.broadcast_to(logger)
    yield
    output.string
  ensure
    Rails.logger.stop_broadcasting_to(logger)
  end

  def flat_keys(hash, prefix = nil)
    hash.flat_map { |key, value| value.is_a?(Hash) ? flat_keys(value, [prefix, key].compact.join(".")) : [[prefix, key].compact.join(".")] }.sort
  end
end
