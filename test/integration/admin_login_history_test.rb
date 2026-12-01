require "test_helper"
require "csv"
require "support/community_support_helpers"

# Support Admin › Login History: administrators only, newest first, Chicago time by default (DST-aware) with a UTC
# switch, filters, pagination, CSV export, separate cumulative/history counts, and an audit row for every access.
class AdminLoginHistoryTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers

  setup do
    @member = create(:onboarded_user, email: "member@example.test")
    @member.update_columns(sign_in_count: 5)
    @admin = create(:onboarded_user, usage_region: "US", otp_secret: User.generate_otp_secret, otp_required_for_login: true)
    @summer = event(@member, Time.utc(2026, 7, 4, 17, 0), ip: "203.0.113.9", platform: "web")
    @winter = event(@member, Time.utc(2026, 12, 1, 18, 0), ip: "2601:240:cf00:405c::1", platform: "macos", status: "failure",
      reason: "invalid_credentials", source: "recovered")
  end

  def event(user, at, ip:, platform:, status: "success", reason: nil, source: "live")
    LoginEvent.create!(user: user, email: user.email, occurred_at: at, ip_address: ip, authentication_method: "password",
      status: status, failure_reason: reason, client_platform: platform, source: source, browser: "Chrome",
      operating_system: "macOS", device_type: "desktop", created_at: Time.current)
  end

  def as_admin
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      sign_in @admin
      yield
    end
  end

  test "ordinary people and signed-out visitors cannot see the page or the export" do
    get admin_login_history_path
    assert_redirected_to new_user_session_path
    sign_in @member
    get admin_login_history_path
    assert_response :not_found
    get admin_login_history_export_path
    assert_response :not_found
    assert_equal 0, LoginHistoryAccessEvent.count
  end

  test "administrators see events newest first in Chicago time by default, with daylight saving" do
    skip "two-factor authentication is not configured in this environment" unless two_factor_authentication_enabled?
    as_admin do
      get admin_login_history_path
      assert_response :success
      assert_includes response.headers["Cache-Control"], "no-store"
      admin_events = LoginEvent.where(user: @admin).pluck(:event_uuid)
      assert_equal 1, admin_events.size, "the administrator's own sign-in is recorded like any other"
      rows = css_select("[data-login-events] tbody tr").reject { |r| admin_events.include?(r["data-login-event"]) }
      assert_equal [@winter.event_uuid, @summer.event_uuid], rows.map { |r| r["data-login-event"] }
      assert_includes rows[0].text, "12:00:00 CST"
      assert_includes rows[1].text, "12:00:00 CDT"
      assert_includes rows[0].text, "Recovered"
      assert_includes rows[0].text, "Failed"
      %w[User\ Email Login\ Date Login\ Time IP\ Address Authentication\ Method Device\ /\ Browser Platform Status].each do |heading|
        assert_select "[data-login-events] th", text: heading
      end
      get admin_login_history_path(tz: "utc", user: @member.id.to_s)
      assert_includes css_select("[data-login-events] tbody tr")[0].text, "18:00:00 UTC"
    end
  end

  test "filters narrow by user, date range, IP range, platform and status; the summary keeps counts apart" do
    skip "two-factor authentication is not configured in this environment" unless two_factor_authentication_enabled?
    as_admin do
      get admin_login_history_path(ip: "2601:240::/32")
      assert_equal [@winter.event_uuid], css_select("[data-login-events] tbody tr").map { |r| r["data-login-event"] }
      get admin_login_history_path(from: "2026-07-01", to: "2026-07-31")
      assert_equal [@summer.event_uuid], css_select("[data-login-events] tbody tr").map { |r| r["data-login-event"] }
      get admin_login_history_path(platform: "macos", status: "failure", user: "member@")
      assert_equal [@winter.event_uuid], css_select("[data-login-events] tbody tr").map { |r| r["data-login-event"] }
      get admin_login_history_path(status: "success", platform: "macos")
      assert_select "[data-login-events] tbody tr", text: /No sign-in events match/
      get admin_login_history_path(ip: "not-an-ip")
      assert_select "[role=alert]", text: /IP address must be/

      get admin_login_history_path(user: @member.id.to_s)
      summary = css_select("[data-login-summary-user='#{@member.id}']").sole
      cells = summary.css("td").map { |c| c.text.strip }
      assert_equal "5", cells[0], "cumulative counter"
      assert_equal "1", cells[1], "website history records"
      assert_equal "1", cells[3], "failed attempts"
      assert_match(/4 not recoverable/, cells[5])
    end
  end

  test "pagination shows 50 per page" do
    skip "two-factor authentication is not configured in this environment" unless two_factor_authentication_enabled?
    rows = 55.times.map do |i|
      {user_id: @member.id, email: @member.email, occurred_at: Time.utc(2026, 11, 1) + i.minutes, authentication_method: "password",
       status: "success", client_platform: "web", source: "live", created_at: Time.current}
    end
    LoginEvent.insert_all(rows)
    as_admin do
      get admin_login_history_path
      assert_select "[data-login-events] tbody tr", 50
      assert_select "[data-login-pagination]", text: /Page 1 of 2/
      get admin_login_history_path(page: 2)
      assert_select "[data-login-events] tbody tr", LoginEvent.count - 50
    end
  end

  test "CSV export follows the filters, neutralizes formulas and is audited like every view" do
    skip "two-factor authentication is not configured in this environment" unless two_factor_authentication_enabled?
    formula = create(:onboarded_user)
    formula.update_columns(email: "=cmd@example.test")
    event(formula, Time.utc(2026, 11, 2, 12), ip: "192.0.2.1", platform: "web")
    as_admin do
      get admin_login_history_path(status: "failure")
      get admin_login_history_export_path(tz: "utc")
      assert_response :success
      assert_includes response.headers["Cache-Control"], "no-store"
      csv = CSV.parse(response.body, headers: true).reject { |row| row["User Email"] == @admin.email }
      assert_equal 3, csv.size
      assert_equal "2026-12-01", csv[0]["Login Date"]
      assert_equal "18:00:00", csv[0]["Login Time"]
      assert_equal "2601:240:cf00:405c::1", csv[0]["IP Address"]
      assert_equal "Recovered", csv[0]["Source"]
      assert_equal "'=cmd@example.test", csv[1]["User Email"]
    end
    audit = LoginHistoryAccessEvent.order(:id).to_a
    assert_equal %w[view export], audit.map(&:action)
    assert_equal [@admin.id] * 2, audit.map(&:actor_id)
    assert_equal({"status" => "failure"}, audit[0].filters)
    assert_equal [1, 4], audit.map(&:result_count), "three member events and the administrator's own sign-in"
  end

  test "the default view shows each account's latest successful sign-in; View More loads its five most recent on request" do
    skip "two-factor authentication is not configured in this environment" unless two_factor_authentication_enabled?
    times = 7.times.map { |i| Time.utc(2026, 11, 20 + i, 15, 30) }
    times.each_with_index { |at, i| event(@member, at, ip: "198.51.100.#{i + 1}", platform: i.even? ? "web" : "macos") }
    as_admin do
      get admin_login_history_path
      assert_response :success
      row = css_select("[data-login-latest-user='#{@member.id}']").sole
      assert_includes row.text, "2026-11-26"
      assert_includes row.text, "09:30:00 CST", "Chicago time"
      assert_includes row.text, "2026-11-26 15:30:00 UTC", "and UTC"
      assert_includes row.text, "Web"
      refute_includes row.text, "198.51.100", "IP addresses only in the expanded view"
      assert_includes row.text, "View More"
      assert_select "[data-login-latest-user='#{@member.id}'] details summary", text: /View More\s*Show Less/
      frame = css_select("[data-login-latest-detail='#{@member.id}'] turbo-frame").sole
      assert_equal "lazy", frame["loading"], "records beyond the latest are queried only when an administrator opens the row"
      assert_equal admin_login_history_recent_path(@member.id), frame["src"]
      assert_select "[data-login-latest] tbody tr[data-login-latest-user]", LoginEvent.successful.distinct.count(:user_id)
      assert_equal 1, LoginHistoryAccessEvent.count

      get admin_login_history_recent_path(@member.id)
      assert_response :success
      assert_includes response.headers["Cache-Control"], "no-store"
      rows = css_select("[data-login-recent='#{@member.id}'] tbody tr")
      assert_equal 5, rows.size
      assert_includes rows[0].text, "2026-11-26 15:30:00 UTC"
      assert_includes rows[0].text, "09:30:00 CST"
      assert_includes rows[0].text, "198.51.100.7"
      assert_includes rows[0].text, "Desktop · macOS · Chrome"
      assert_includes rows[4].text, "198.51.100.3"
      %w[IP\ Address Platform].each { |h| assert_select "[data-login-recent] th", text: h }
      assert_select "[data-login-recent] th", text: /User-Agent/
      refute_includes response.body, "198.51.100.2", "the display stops at five"
      assert_equal 9, LoginEvent.where(user: @member).count, "older records stay stored"
      audit = LoginHistoryAccessEvent.order(:id).last
      assert_equal ["view", {"view" => "recent", "user" => @member.id.to_s}, 5], [audit.action, audit.filters, audit.result_count]
    end
  end

  test "View More is administrators only" do
    get admin_login_history_recent_path(@member.id)
    assert_redirected_to new_user_session_path
    sign_in @member
    get admin_login_history_recent_path(@member.id)
    assert_response :not_found
    assert_equal 0, LoginHistoryAccessEvent.count
  end
end
