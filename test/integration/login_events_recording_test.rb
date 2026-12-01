require "test_helper"
require "support/billie_method_stub"

# Login History (docs/operations/LOGIN_HISTORY.md): every sign-in path writes exactly one LoginEvent, a later sign-in
# never overwrites an earlier one, and no password, code, token or cookie value is stored.
class LoginEventsRecordingTest < ActionDispatch::IntegrationTest
  include BillieMethodStub

  PASSWORD = "Sunny-Ledger-Harbor-84!"
  MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
  IPHONE_SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1"
  MAC_APP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD)
    @user.update_columns(sign_in_count: 0, current_sign_in_at: nil, last_sign_in_at: nil, current_sign_in_ip: nil, last_sign_in_ip: nil)
  end

  def web_sign_in(email: @user.email, password: PASSWORD, agent: MAC_CHROME, ip: "203.0.113.10")
    post user_session_path, params: {user: {email: email, password: password, remember_me: "0"}},
      headers: {"User-Agent" => agent, "REMOTE_ADDR" => ip}
  end

  def secrets_absent!(*values)
    dump = LoginEvent.all.map(&:attributes).to_s
    values.compact.each { |value| refute_includes dump, value }
  end

  test "a website password sign-in records one successful event with the session, IP and device" do
    assert_difference -> { LoginEvent.count } => 1, -> { @user.reload.sign_in_count } => 1 do
      web_sign_in
    end
    event = LoginEvent.sole
    assert_equal [@user.id, @user.email, "success", "password", "live", "web"],
      [event.user_id, event.email, event.status, event.authentication_method, event.source, event.client_platform]
    assert_equal "203.0.113.10", event.ip_address.to_s
    assert_equal ["desktop", "macOS", "Chrome"], [event.device_type, event.operating_system, event.browser]
    assert_equal UserSession.where(user: @user, kind: "web").sole.id, event.user_session_id
    assert event.request_id.present?
    assert event.event_uuid.present?
    secrets_absent!(PASSWORD, cookies["_bullet_train_session"], *UserSession.pluck(:token_digest))
  end

  test "later sign-ins add rows and never overwrite earlier ones; IPv6 is kept" do
    web_sign_in(ip: "203.0.113.10")
    delete destroy_user_session_path
    web_sign_in(agent: IPHONE_SAFARI, ip: "2001:db8::42")
    events = LoginEvent.order(:occurred_at).to_a
    assert_equal 2, events.size
    assert_equal ["203.0.113.10", "2001:db8::42"], events.map { |e| e.ip_address.to_s }
    assert_equal ["desktop", "mobile"], events.map(&:device_type)
    assert_equal ["macOS", "iOS"], events.map(&:operating_system)
    assert_equal @user.reload.sign_in_count, LoginEvent.successful.where(user: @user, client_platform: "web").count
  end

  test "a wrong password and an unknown address are recorded as failures without the password" do
    web_sign_in(password: "Wrong-Password-Guess-1")
    web_sign_in(email: "Nobody@Example.test", password: "Another-Guess-2")
    assert_equal 0, @user.reload.sign_in_count
    failures = LoginEvent.where(status: "failure").order(:occurred_at).to_a
    assert_equal 2, failures.size
    assert_equal [@user.id, nil], failures.map(&:user_id)
    assert_equal [@user.email, "nobody@example.test"], failures.map(&:email)
    assert_equal %w[invalid_credentials invalid_credentials], failures.map(&:failure_reason)
    assert_equal %w[password password], failures.map(&:authentication_method)
    secrets_absent!("Wrong-Password-Guess-1", "Another-Guess-2")
  end

  test "visiting a protected page without a session is not a failed sign-in" do
    get finance_dashboard_path
    assert_redirected_to new_user_session_path
    assert_equal 0, LoginEvent.count
  end

  test "two-factor sign-in records the code step as the method, and wrong codes as failures" do
    skip "two-factor authentication is not configured in this environment" unless two_factor_authentication_enabled?
    guarded = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD,
      otp_secret: User.generate_otp_secret, otp_required_for_login: true)
    guarded.update_columns(sign_in_count: 0, current_sign_in_at: nil, last_sign_in_at: nil, current_sign_in_ip: nil, last_sign_in_ip: nil)
    web_sign_in(email: guarded.email)
    assert_equal 0, LoginEvent.count, "the password step alone is not a sign-in"
    post users_two_factor_sign_in_path, params: {user: {otp_attempt: "000000"}}
    post users_two_factor_sign_in_path, params: {user: {otp_attempt: guarded.otp.now}}
    events = LoginEvent.where(user: guarded).order(:occurred_at)
    assert_equal [["failure", "invalid_two_factor_code"], ["success", nil]], events.pluck(:status, :failure_reason)
    assert_equal %w[password_two_factor password_two_factor], events.pluck(:authentication_method)
    assert_equal 1, guarded.reload.sign_in_count
  end

  test "app sign-ins record the app platform and the app session, and failures record the reason" do
    post "/api/client/v1/session", params: {email: @user.email, password: "Wrong-App-Guess-3"}, as: :json,
      headers: {"User-Agent" => MAC_APP, "REMOTE_ADDR" => "198.51.100.7"}
    assert_response :unauthorized
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json,
      headers: {"User-Agent" => MAC_APP, "REMOTE_ADDR" => "198.51.100.7"}
    assert_response :created
    token = response.parsed_body.fetch("token")
    failure, success = LoginEvent.order(:occurred_at).to_a
    assert_equal ["failure", "invalid_credentials", "app_password"], [failure.status, failure.failure_reason, failure.authentication_method]
    assert_equal ["success", "app_password", "macos", "BillieWeather app", "198.51.100.7"],
      [success.status, success.authentication_method, success.client_platform, success.browser, success.ip_address.to_s]
    assert_equal UserSession.where(user: @user, kind: "app").sole.id, success.user_session_id
    assert_equal 0, @user.reload.sign_in_count, "app sign-ins are not part of Devise's website counter"
    secrets_absent!(token, "Wrong-App-Guess-3", UserSession.digest(token))
  end

  test "app sign-ins without a User-Agent use the app's platform label (Windows and macOS)" do
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json,
      headers: {"User-Agent" => "", "X-Billie-Client-Platform" => "windows", "REMOTE_ADDR" => "198.51.100.8"}
    assert_response :created
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json,
      headers: {"User-Agent" => "", "X-Billie-Client-Platform" => "macos", "REMOTE_ADDR" => "198.51.100.8"}
    assert_response :created
    assert_equal [["windows", "Windows", "desktop"], ["macos", "macOS", "desktop"]],
      LoginEvent.order(:occurred_at, :id).pluck(:client_platform, :operating_system, :device_type)
    post "/users/sign_in", params: {user: {email: @user.email, password: PASSWORD}},
      headers: {"User-Agent" => "", "X-Billie-Client-Platform" => "macos"}
    assert_equal "web", LoginEvent.newest_first.first.client_platform, "the website never trusts the app's label"
  end

  test "a history write failure never blocks the sign-in" do
    stub_method(LoginEvent, :upsert, ->(*, **) { raise ActiveRecord::StatementInvalid, "synthetic outage" }) do
      web_sign_in
    end
    assert_redirected_to finance_dashboard_path
    assert_equal 1, @user.reload.sign_in_count
  end

  test "a retried write for the same request updates the event instead of duplicating it" do
    request = ActionDispatch::TestRequest.create("REMOTE_ADDR" => "192.0.2.5", "action_dispatch.request_id" => "req-synthetic-1")
    2.times { LoginEvents::Recorder.record(request: request, user: @user, status: "success", method: "password") }
    assert_equal 1, LoginEvent.where(request_id: "req-synthetic-1").count
    LoginEvents::Recorder.refuse(request, "two_factor_unavailable")
    assert_equal ["failure", "two_factor_unavailable"], LoginEvent.where(request_id: "req-synthetic-1").pick(:status, :failure_reason)
  end

  test "several sign-ins on one kept browser session are separate events" do
    session, _secret = UserSession.issue!(@user, kind: "web")
    %w[req-a req-b].each do |id|
      request = ActionDispatch::TestRequest.create("REMOTE_ADDR" => "192.0.2.6", "action_dispatch.request_id" => id)
      LoginEvents::Recorder.record(request: request, user: @user, status: "success", method: "password", session_id: session.id)
    end
    assert_equal 2, LoginEvent.where(user_session_id: session.id).count
  end

  test "a failed history write inside a transaction leaves that transaction usable" do
    request = ActionDispatch::TestRequest.create("REMOTE_ADDR" => "192.0.2.7", "action_dispatch.request_id" => "req-c")
    User.transaction do
      LoginEvents::Recorder.record(request: request, user: @user, status: "success", method: "x" * 40)
      assert_equal @user.id, User.where(id: @user.id).pick(:id), "the outer transaction still answers"
    end
    assert_equal 0, LoginEvent.count
  end
end
