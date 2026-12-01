require "test_helper"

class LoginEvents::RetentionTest < ActiveSupport::TestCase
  NOW = Time.utc(2031, 12, 1, 12)

  def event(user, at, ip: "192.0.2.10")
    LoginEvent.create!(user: user, email: user.email, occurred_at: at, ip_address: ip, authentication_method: "password",
      status: "success", client_platform: "web", created_at: at)
  end

  test "five years by default: events, their IPs and the access audit expire only after five years" do
    user = create(:onboarded_user, current_sign_in_at: NOW - 1.day, last_sign_in_at: NOW - 2.days)
    old = event(user, NOW - 5.years - 1.second)
    edge = event(user, NOW - 5.years)
    recent = event(user, NOW - 4.years)
    LoginHistoryAccessEvent.create!(actor: user, actor_email: user.email, action: "view", created_at: NOW - 5.years - 1.day)
    kept_audit = LoginHistoryAccessEvent.create!(actor: user, actor_email: user.email, action: "export", created_at: NOW - 1.year)
    result = LoginEvents::Retention.call(now: NOW, env: {})
    assert_equal({login_events_removed: 1, login_event_ips_cleared: 0, login_history_access_events_removed: 1,
      current_sign_in_ips_cleared: 0, last_sign_in_ips_cleared: 0}, result)
    refute LoginEvent.exists?(old.id)
    assert_equal "192.0.2.10", edge.reload.ip_address.to_s
    assert_equal "192.0.2.10", recent.reload.ip_address.to_s
    assert_equal [kept_audit.id], LoginHistoryAccessEvent.pluck(:id)
  end

  test "a shorter IP period clears addresses but keeps the date and time of the sign-in" do
    user = create(:onboarded_user)
    two_years = event(user, NOW - 2.years - 1.day)
    env = {"BILLIE_LOGIN_IP_RETENTION_YEARS" => "2"}
    assert_equal 1, LoginEvents::Retention.call(now: NOW, env: env)[:login_event_ips_cleared]
    assert_nil two_years.reload.ip_address
    assert_equal NOW - 2.years - 1.day, two_years.occurred_at
  end

  test "the IP period can never exceed the history period, and invalid settings are refused" do
    assert_equal 3.years, LoginEvents::Retention.ip_period({"BILLIE_LOGIN_IP_RETENTION_YEARS" => "8", "BILLIE_LOGIN_HISTORY_RETENTION_YEARS" => "3"})
    assert_equal 5.years, LoginEvents::Retention.history_period({})
    assert_raises(ArgumentError) { LoginEvents::Retention.history_period({"BILLIE_LOGIN_HISTORY_RETENTION_YEARS" => "0"}) }
    assert_raises(ArgumentError) { LoginEvents::Retention.history_period({"BILLIE_LOGIN_HISTORY_RETENTION_YEARS" => "five"}) }
  end

  test "deleting an account removes its login history" do
    user = create(:onboarded_user)
    event(user, NOW - 1.day)
    user.destroy!
    assert_equal 0, LoginEvent.count
  end
end
