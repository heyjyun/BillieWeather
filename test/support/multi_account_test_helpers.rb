# Shared helpers for the Multi-Account 1.0 website tests (docs/architecture/multi-account.md).
module MultiAccountTestHelpers
  PASSWORD = "a-long-multi-account-password-1"

  def ma_user(email, nickname)
    create(:onboarded_user, email: email, nickname: nickname, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
  end

  # Signs in through the real website form (CSRF off in tests unless a test turns it on).
  def ma_sign_in(user, password: PASSWORD, remember: false, client: self)
    client.post user_session_path, params: {user: {email: user.email, password: password, remember_me: remember ? "1" : "0"}}
    assert client.response.redirect?, "website sign-in failed for #{user.email}: #{client.response.status}"
  end

  # Adds another account the way the menu does: park the current one, then sign in.
  def ma_add(user, client: self, remember: false)
    client.post add_multi_account_path
    assert_equal new_user_session_path, URI(client.response.location).path
    ma_sign_in(user, client: client, remember: remember)
  end

  # Closing the browser drops every cookie without an expiry date (the Rails session, the list's live marker, and
  # the list itself unless it holds a remembered account).
  def ma_restart_browser(client = self)
    client.cookies.delete("_billieweather_session")
    client.cookies.delete(DeviceAccounts::LIVE_COOKIE)
  end

  def ma_switch(user, client: self)
    client.post switch_multi_account_path, params: {user_id: user.id}
  end

  # The decrypted device list cookie: [{"u" => id, "s" => secret}, ...].
  def ma_device_list(client = self)
    value = client.cookies[DeviceAccounts::COOKIE]
    return [] if value.blank?
    env = Rack::MockRequest.env_for("/", "HTTP_COOKIE" => "#{DeviceAccounts::COOKIE}=#{Rack::Utils.escape(value)}")
    data = ActionDispatch::Request.new(Rails.application.env_config.merge(env)).cookie_jar.encrypted[DeviceAccounts::COOKIE]
    data.is_a?(Hash) ? Array(data["a"]) : []
  end

  def ma_secret(user, client = self) = ma_device_list(client).find { |item| item["u"] == user.id }&.dig("s")

  def ma_session(user, client = self) = UserSession.find_by(token_digest: UserSession.digest(ma_secret(user, client)))

  # Who the browser is signed in as, read from the page (the account menu's trigger).
  def ma_current_email(client = self)
    client.get finance_dashboard_path
    return nil unless client.response.successful?
    client.css_select(".bw-account-trigger small").first&.text&.strip
  end
end
