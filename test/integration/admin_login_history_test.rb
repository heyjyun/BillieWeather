require "test_helper"
require "csv"
require "support/community_support_helpers"

# Support Admin › Login History (docs/operations/LOGIN_HISTORY.md). Administrators are ordinary signed-in accounts
# listed in BILLIE_ADMIN_OWNER_IDS (owner policy 2026-12-01: no 2FA). The default page reads only one page of each
# account's latest successful sign-in; View More reads exactly five rows for one account on request; the full history
# (filters, summary, pagination, CSV) is the separate Search page. Every view and export is audited.
class AdminLoginHistoryTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers

  setup do
    @member = create(:onboarded_user, email: "member@example.test")
    @member.update_columns(sign_in_count: 5)
    @admin = create(:onboarded_user, usage_region: "US")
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
    with_env("BILLIE_ADMIN_OWNER_IDS" => "#{SecureRandom.uuid}, #{@admin.finance_owner_uid}") do
      sign_in @admin
      yield
    end
  end

  # SQL statements that read login_events during the block (the actual database work, not HTML attributes).
  def login_event_queries
    queries = []
    callback = ->(*, payload) { queries << payload[:sql] if payload[:sql].match?(/\A\s*SELECT\b.*\bFROM "login_events"/im) }
    ActiveSupport::Notifications.subscribed(callback, "sql.active_record") { yield }
    queries
  end

  test "signed-out visitors, ordinary accounts and unlisted accounts cannot reach any Login History page" do
    paths = [admin_login_history_path, admin_login_history_search_path, admin_login_history_recent_path(@member.id),
      admin_login_history_export_path]
    paths.each do |path|
      get path
      assert_includes [302, 401], response.status, path
    end
    sign_in @member
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      paths.each do |path|
        get path
        assert_response :not_found, path
      end
    end
    with_env("BILLIE_ADMIN_OWNER_IDS" => @member.id.to_s) do
      get admin_login_history_path
      assert_response :not_found, "a numeric user id is not an administrator identifier"
    end
    assert_equal 0, LoginHistoryAccessEvent.count
  end

  test "the default page shows only each account's latest successful sign-in, with two login_events queries" do
    times = 7.times.map { |i| Time.utc(2026, 11, 20 + i, 15, 30) }
    times.each_with_index { |at, i| event(@member, at, ip: "198.51.100.#{i + 1}", platform: i.even? ? "web" : "macos") }
    other = create(:onboarded_user, email: "other@example.test")
    event(other, Time.utc(2026, 11, 28, 1, 0), ip: "192.0.2.50", platform: "windows")
    as_admin do
      queries = login_event_queries { get admin_login_history_path }
      assert_response :success
      assert_includes response.headers["Cache-Control"], "no-store"
      assert_equal 2, queries.size, "one account count and one page of latest rows:\n#{queries.join("\n")}"
      assert_match(/COUNT\(DISTINCT/i, queries[0])
      assert_match(/DISTINCT ON/i, queries[1])
      assert_match(/LIMIT \$?\d+|LIMIT 50/i, queries[1])

      assert_select "[data-login-events]", 0, "the full events table is not on the default page"
      assert_select "[data-login-summary]", 0, "nor the per-account summary"
      assert_select "[data-login-history-filters]", 0
      assert_select "a[data-login-history-search-link][href='#{admin_login_history_search_path}']"
      rows = css_select("[data-login-latest] tbody tr[data-login-latest-user]")
      assert_equal [@admin, other, @member].map { |u| u.id.to_s }, rows.map { |r| r["data-login-latest-user"] },
        "one row per account, newest first (the administrator's own sign-in is recorded like any other)"
      row = css_select("[data-login-latest-user='#{@member.id}']").sole
      assert_includes row.text, "2026-11-26"
      assert_includes row.text, "09:30:00 CST", "Chicago time"
      assert_includes row.text, "2026-11-26 15:30:00 UTC", "and UTC"
      assert_includes row.text, "Web"
      refute_includes row.text, "198.51.100", "IP addresses only in the expanded view"
      assert_select "[data-login-latest-user='#{@member.id}'] details summary", text: /View More\s*Show Less/
      more = css_select("details[data-login-latest-more='#{@member.id}']").sole
      assert_equal admin_login_history_recent_path(@member.id), more["data-src"], "fetched by the script only when opened"
      assert_select "tr[data-login-latest-detail='#{@member.id}'][hidden]", 1
      assert_select "tr[data-login-latest-detail='#{@member.id}'] [data-login-recent-slot]", text: /Loading/
      assert_select "script[src^='/billie-login-history.js']"
      refute_includes response.body, "198.51.100.6", "no older sign-in is rendered by default"
    end
    audit = LoginHistoryAccessEvent.sole
    assert_equal ["view", {"view" => "latest", "page" => "1"}, 3, @admin.id], [audit.action, audit.filters, audit.result_count, audit.actor_id]
  end

  test "View More reads exactly the five most recent successful sign-ins of one account, the latest included" do
    times = 7.times.map { |i| Time.utc(2026, 11, 20 + i, 15, 30) }
    times.each_with_index { |at, i| event(@member, at, ip: "198.51.100.#{i + 1}", platform: i.even? ? "web" : "macos") }
    as_admin do
      queries = login_event_queries { get admin_login_history_recent_path(@member.id) }
      assert_response :success
      assert_includes response.headers["Cache-Control"], "no-store"
      assert_equal 1, queries.size, queries.join("\n")
      assert_match(/"login_events"\."user_id" = /, queries[0])
      assert_match(/LIMIT/i, queries[0])
      rows = css_select("[data-login-recent='#{@member.id}'] tbody tr")
      assert_equal 5, rows.size
      assert_includes rows[0].text, "2026-11-26 15:30:00 UTC", "the latest sign-in is the first of the five"
      assert_includes rows[0].text, "09:30:00 CST"
      assert_includes rows[0].text, "198.51.100.7"
      assert_includes rows[0].text, "Desktop · macOS · Chrome"
      assert_includes rows[4].text, "198.51.100.3"
      %w[IP\ Address Platform].each { |h| assert_select "[data-login-recent] th", text: h }
      assert_select "[data-login-recent] th", text: /User-Agent/
      refute_includes response.body, "198.51.100.2", "the display stops at five"
      refute_includes response.body, "203.0.113.9", "older sign-ins stay out of the expanded view"
      assert_select "[data-login-recent-fragment='#{@member.id}']"
      assert_select "a[href='#{admin_login_history_search_path(user: @member.id)}']"
      assert_equal 9, LoginEvent.where(user: @member).count, "nothing is deleted because it is not shown"
    end
    audit = LoginHistoryAccessEvent.sole
    assert_equal ["view", {"view" => "recent", "user" => @member.id.to_s}, 5], [audit.action, audit.filters, audit.result_count]
  end

  test "the default page is paginated on the server with no cap on accounts" do
    per_page = Admin::LoginHistoryController::PER_PAGE
    users = create_list(:user, per_page + 2)
    LoginEvent.insert_all(users.each_with_index.map do |user, i|
      {user_id: user.id, email: user.email, occurred_at: Time.utc(2026, 11, 1) + i.minutes, authentication_method: "password",
       status: "success", client_platform: "web", source: "live", created_at: Time.current}
    end)
    as_admin do
      get admin_login_history_path
      accounts = LoginEvent.successful.distinct.count(:user_id)
      assert_equal per_page + 4, accounts, "the generated accounts, the member and the administrator"
      assert_select "[data-login-latest] tbody tr[data-login-latest-user]", per_page
      assert_select "[data-login-accounts='#{accounts}']"
      assert_select "[data-login-pagination]", text: /Page 1 of 2/
      queries = login_event_queries { get admin_login_history_path(page: 2) }
      assert_select "[data-login-latest] tbody tr[data-login-latest-user]", accounts - per_page
      assert_match(/OFFSET/i, queries.last)
      page_two = css_select("[data-login-latest] tbody tr[data-login-latest-user]").map { |r| r["data-login-latest-user"] }
      assert_equal [users[1].id, users[0].id, @member.id].map(&:to_s), page_two.last(3), "oldest latest sign-ins on the last page"
    end
  end

  test "Search shows every attempt newest first in Chicago time by default, with daylight saving and a UTC switch" do
    as_admin do
      get admin_login_history_search_path
      assert_response :success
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
      assert_select "form[data-login-history-filters][action='#{admin_login_history_search_path}']"
      get admin_login_history_search_path(tz: "utc", user: @member.id.to_s)
      assert_includes css_select("[data-login-events] tbody tr")[0].text, "18:00:00 UTC"
    end
    assert_equal [{"view" => "search"}, {"user" => @member.id.to_s, "view" => "search"}],
      LoginHistoryAccessEvent.order(:id).pluck(:filters)
  end

  test "Search filters narrow by user, date range, IP range, platform and status; the summary keeps counts apart" do
    as_admin do
      get admin_login_history_search_path(ip: "2601:240::/32")
      assert_equal [@winter.event_uuid], css_select("[data-login-events] tbody tr").map { |r| r["data-login-event"] }
      get admin_login_history_search_path(from: "2026-07-01", to: "2026-07-31")
      assert_equal [@summer.event_uuid], css_select("[data-login-events] tbody tr").map { |r| r["data-login-event"] }
      get admin_login_history_search_path(platform: "macos", status: "failure", user: "member@")
      assert_equal [@winter.event_uuid], css_select("[data-login-events] tbody tr").map { |r| r["data-login-event"] }
      get admin_login_history_search_path(status: "success", platform: "macos")
      assert_select "[data-login-events] tbody tr", text: /No sign-in events match/
      get admin_login_history_search_path(ip: "not-an-ip")
      assert_select "[role=alert]", text: /IP address must be/

      get admin_login_history_search_path(user: @member.id.to_s)
      summary = css_select("[data-login-summary-user='#{@member.id}']").sole
      cells = summary.css("td").map { |c| c.text.strip }
      assert_equal "5", cells[0], "cumulative counter"
      assert_equal "1", cells[1], "website history records"
      assert_equal "1", cells[3], "failed attempts"
      assert_match(/4 not recoverable/, cells[5])
    end
  end

  test "Search pagination shows 50 per page" do
    rows = 55.times.map do |i|
      {user_id: @member.id, email: @member.email, occurred_at: Time.utc(2026, 11, 1) + i.minutes, authentication_method: "password",
       status: "success", client_platform: "web", source: "live", created_at: Time.current}
    end
    LoginEvent.insert_all(rows)
    as_admin do
      get admin_login_history_search_path
      assert_select "[data-login-events] tbody tr", 50
      assert_select "[data-login-pagination]", text: /Page 1 of 2/
      get admin_login_history_search_path(page: 2)
      assert_select "[data-login-events] tbody tr", LoginEvent.count - 50
    end
  end

  test "CSV export follows the filters, neutralizes formulas and is audited like every view" do
    formula = create(:onboarded_user)
    formula.update_columns(email: "=cmd@example.test")
    event(formula, Time.utc(2026, 11, 2, 12), ip: "192.0.2.1", platform: "web")
    as_admin do
      get admin_login_history_search_path(status: "failure")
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
    assert_equal [{"status" => "failure", "view" => "search"}, {}], audit.map(&:filters)
    assert_equal [1, 4], audit.map(&:result_count), "three member events and the administrator's own sign-in"
  end
end
