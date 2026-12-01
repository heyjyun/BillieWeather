require "test_helper"
require "support/admin_test_helpers"

# A workspace switch must not be undone by a read that was already in flight (the Overview's async /app.json
# sections): such a read carries the pre-switch cookie, and if it wrote that session back after the switch the
# browser would silently return to the previous workspace (DemoStudio::DataContext#keep_concurrent_workspace_switch).
class DemoStudioSessionRaceTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include AdminTestHelpers

  COOKIE = "_billieweather_session"

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    grant_admin!(@admin)
    sign_in @admin
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D1", months: 1}}
    @d1 = DemoStudio::Workspace.owned_by(@admin).find_by!(profile_key: "library:D1")
    assert @d1.ready?, @d1.error
    get finance_dashboard_path # settle the session (flash shown and cleared)
  end

  def session_cookie_written? = response.headers["Set-Cookie"].to_s.include?("#{COOKIE}=")

  test "a read that started before the switch does not write the old selection back" do
    before_switch = cookies[COOKIE]
    post demo_studio_context_path, params: {workspace_id: @d1.id}
    after_switch = cookies[COOKIE]
    assert_not_equal before_switch, after_switch

    # The in-flight read finishes after the switch, carrying the old cookie.
    cookies[COOKIE] = before_switch
    get finance_dashboard_path(format: :json, section: "flow")
    assert_response :success
    assert_not session_cookie_written?, "an unchanged read must not send the session cookie back"

    # The browser kept the newest cookie, so the switch stands.
    cookies[COOKIE] = after_switch
    get finance_accounts_path
    assert_select "#workspace-switcher[data-context=demo]"
  end

  test "returning to Personal is not undone by a read in flight either" do
    post demo_studio_context_path, params: {workspace_id: @d1.id}
    follow_redirect!
    in_demo = cookies[COOKIE]
    delete demo_studio_context_path
    personal = cookies[COOKIE]
    cookies[COOKIE] = in_demo
    get finance_accounts_path
    assert_not session_cookie_written?
    cookies[COOKIE] = personal
    get finance_accounts_path
    assert_select "#workspace-switcher[data-context=demo]", 0
  end

  test "a read that shows a flash still writes the session, so the message is not shown twice" do
    post demo_studio_context_path, params: {workspace_id: @d1.id}
    get finance_dashboard_path # renders and clears the "switched" notice
    assert session_cookie_written?
  end

  test "ordinary accounts keep the normal session behavior" do
    sign_out @admin
    person = create(:onboarded_user, usage_region: "US")
    sign_in person
    get finance_accounts_path
    assert session_cookie_written?
  end
end
