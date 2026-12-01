require "application_system_test_case"

# Login History lazy loading, measured in a real browser (docs/operations/LOGIN_HISTORY.md): the default page makes
# no View More requests and reads only the latest rows; opening View More makes exactly one request that reads one
# account's five rows; Show Less collapses it and reopening reuses the loaded frame (no second request).
class AdminLoginHistoryLazyTest < ApplicationSystemTestCase
  setup do
    @admin = create(:onboarded_user, usage_region: "US")
    @member = create(:onboarded_user, email: "member-lazy@example.test")
    @other = create(:onboarded_user, email: "other-lazy@example.test")
    7.times do |i|
      LoginEvent.create!(user: @member, email: @member.email, occurred_at: Time.utc(2026, 11, 20 + i, 15, 30),
        ip_address: "198.51.100.#{i + 1}", authentication_method: "password", status: "success", client_platform: "web",
        source: "live", browser: "Chrome", operating_system: "macOS", device_type: "desktop", created_at: Time.current)
    end
    LoginEvent.create!(user: @other, email: @other.email, occurred_at: Time.utc(2026, 11, 28, 1), ip_address: "192.0.2.50",
      authentication_method: "password", status: "success", client_platform: "windows", source: "live", created_at: Time.current)
    @previous_admins = ENV["BILLIE_ADMIN_OWNER_IDS"]
    ENV["BILLIE_ADMIN_OWNER_IDS"] = @admin.finance_owner_uid
    @requests = []
    @queries = []
    @request_sub = ActiveSupport::Notifications.subscribe("process_action.action_controller") do |*, payload|
      @requests << "#{payload[:controller]}##{payload[:action]}" if payload[:controller] == "Admin::LoginHistoryController"
    end
    @sql_sub = ActiveSupport::Notifications.subscribe("sql.active_record") do |*, payload|
      @queries << payload[:sql] if payload[:sql].match?(/\A\s*SELECT\b.*\bFROM "login_events"/im)
    end
    login_as(@admin, scope: :user)
  end

  teardown do
    ActiveSupport::Notifications.unsubscribe(@request_sub)
    ActiveSupport::Notifications.unsubscribe(@sql_sub)
    ENV["BILLIE_ADMIN_OWNER_IDS"] = @previous_admins
  end

  def recent_requests = @requests.count("Admin::LoginHistoryController#recent")

  test "View More is fetched only when opened, once, and Show Less collapses it" do
    visit admin_login_history_path
    assert_selector "[data-login-latest-user='#{@member.id}']", text: "View More"
    sleep 1 # give a would-be eager frame time to load
    assert_equal ["Admin::LoginHistoryController#index"], @requests
    assert_equal 0, recent_requests, "no View More request on page load"
    assert_equal 2, @queries.size, "the default page reads the account count and one page of latest rows:\n#{@queries.join("\n")}"
    assert_no_text "198.51.100"
    refute_selector "[data-login-recent]"

    @queries.clear
    within("[data-login-latest-user='#{@member.id}']") { find("summary").click }
    assert_selector "[data-login-recent='#{@member.id}'] tbody tr", count: 5
    assert_text "198.51.100.7"
    assert_no_text "198.51.100.2"
    assert_equal 1, recent_requests, "opening View More makes exactly one request"
    assert_equal 1, @queries.size, "and that request reads only this account's five rows"
    assert_match(/LIMIT/i, @queries.first)
    within("[data-login-latest-user='#{@member.id}']") { assert_text "Show Less" }
    assert_equal 0, @requests.count("Admin::LoginHistoryController#recent") - 1, "the other account's View More was not loaded"

    within("[data-login-latest-user='#{@member.id}']") { find("summary").click }
    assert_no_selector "[data-login-recent='#{@member.id}']", visible: true
    within("[data-login-latest-user='#{@member.id}']") { assert_text "View More" }
    within("[data-login-latest-user='#{@member.id}']") { find("summary").click }
    assert_selector "[data-login-recent='#{@member.id}'] tbody tr", count: 5
    assert_equal 1, recent_requests, "reopening reuses the loaded frame"
    assert_equal 2, LoginHistoryAccessEvent.count, "the page view and the one View More request are audited"
  end
end
