require "test_helper"

class LoginEvents::RecoveryTest < ActiveSupport::TestCase
  T = Time.utc(2026, 12, 1, 6, 25, 44, 500_000)
  CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"

  setup do
    @user = create(:onboarded_user)
    @other = create(:onboarded_user)
    [@user, @other].each { |user| user.update_columns(sign_in_count: 0, current_sign_in_at: nil, last_sign_in_at: nil, current_sign_in_ip: nil, last_sign_in_ip: nil) }
  end

  def session_at(user, at, kind: "web")
    record, _secret = UserSession.issue!(user, kind: kind)
    record.update_columns(created_at: at, expires_at: at + 30.days)
    record
  end

  def request(id, started, completed, action:, ip:, status: 303, path: "/users/sign_in", agent: CHROME)
    {"request_id" => id, "started_at" => started.iso8601(6), "completed_at" => completed&.iso8601(6), "action" => action,
     "status" => status, "ip" => ip, "path" => path, "method" => "POST", "user_agent" => agent}
  end

  test "joins each session row to the one sign-in request in flight and keeps the evidence's own values only" do
    web = session_at(@user, T)
    app = session_at(@other, T + 60, kind: "app")
    evidence = {"requests" => [
      request("r-web", T - 0.2, T + 0.1, action: "SessionsController#create", ip: "2601:240:cf00:405c::5"),
      request("r-page", T - 0.1, T + 0.05, action: "Finance::DashboardController#show", ip: "192.0.2.99", status: 200, path: "/app"),
      request("r-app", T + 59.9, T + 60.2, action: "ClientApi::V1::SessionsController#create", ip: "198.51.100.3", status: 201,
        path: "/api/client/v1/session", agent: nil),
      request("r-fail", T + 100, T + 100.3, action: "SessionsController#create", ip: "192.0.2.50", status: 422)
    ]}
    report = LoginEvents::Recovery.new(evidence: evidence, now: T + 1.day).call(dry_run: false)
    assert_equal 2, report[:imported]
    assert_equal 1, report[:unattributable_failed_attempts_in_logs]

    web_event = LoginEvent.find_by!(user_session_id: web.id)
    assert_equal ["recovered", "success", "password", "2601:240:cf00:405c::5", "r-web", "web", "Chrome", "macOS"],
      [web_event.source, web_event.status, web_event.authentication_method, web_event.ip_address.to_s, web_event.request_id,
        web_event.client_platform, web_event.browser, web_event.operating_system]
    assert_equal T, web_event.occurred_at
    assert_equal @user.email, web_event.email

    app_event = LoginEvent.find_by!(user_session_id: app.id)
    assert_equal ["app_password", "198.51.100.3", "unknown", nil, nil], [app_event.authentication_method, app_event.ip_address.to_s,
      app_event.client_platform, app_event.operating_system, app_event.device_type]
    refute LoginEvent.exists?(ip_address: "192.0.2.50"), "failed attempts cannot be attributed and are not imported"
  end

  test "without a unique match the event keeps its time and leaves the IP and device empty" do
    lonely = session_at(@user, T)
    crowded = session_at(@other, T + 30)
    evidence = {"requests" => [
      request("a", T + 29.9, T + 30.1, action: "SessionsController#create", ip: "192.0.2.1"),
      request("b", T + 29.95, T + 30.2, action: "SessionsController#create", ip: "192.0.2.2")
    ]}
    report = LoginEvents::Recovery.new(evidence: evidence, now: T + 1.day).call(dry_run: false)
    assert_equal 1, report[:ambiguous_log_matches]
    [lonely, crowded].each do |session|
      event = LoginEvent.find_by!(user_session_id: session.id)
      assert_nil event.ip_address
      assert_nil event.browser
      assert_equal "web_session", event.authentication_method
      assert_equal "user_sessions", event.source_detail
    end
  end

  test "uses Devise's last two sign-ins when the session row is gone, without duplicating covered ones" do
    covered = session_at(@user, T)
    @user.update_columns(current_sign_in_at: T + 0.4, current_sign_in_ip: "203.0.113.4",
      last_sign_in_at: T - 2.days, last_sign_in_ip: "203.0.113.3", sign_in_count: 2)
    LoginEvents::Recovery.new(now: T + 1.day).call(dry_run: false)
    events = LoginEvent.where(user: @user).order(:occurred_at)
    assert_equal [nil, covered.id], events.pluck(:user_session_id)
    devise_only = events.first
    assert_equal ["203.0.113.3", T - 2.days, "users.current/last_sign_in (Devise trackable)"],
      [devise_only.ip_address.to_s, devise_only.occurred_at, devise_only.source_detail]
  end

  test "a dry run writes nothing, and a repeated import adds nothing" do
    session_at(@user, T)
    recovery = -> { LoginEvents::Recovery.new(now: T + 1.day) }
    assert_equal 1, recovery.call.call(dry_run: true)[:events_to_import]
    assert_equal 0, LoginEvent.count
    recovery.call.call(dry_run: false)
    second = recovery.call.call(dry_run: false)
    assert_equal 0, second[:events_to_import]
    assert_equal 1, second[:sessions_already_recorded]
    assert_equal 1, LoginEvent.count
  end

  test "malformed log rows are counted and skipped" do
    report = LoginEvents::Recovery.new(evidence: {"requests" => [{"request_id" => "x"}, {"started_at" => "nope"}]}, now: T).call
    assert_equal 2, report[:malformed_log_requests]
  end
end
