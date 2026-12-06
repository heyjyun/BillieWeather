require "test_helper"
require "support/admin_test_helpers"
require "support/community_support_helpers"

# Regression net for the Admin feature inventory (docs/operations/ADMIN_FEATURE_INVENTORY.md). If an admin page
# silently disappears (route removed, gate broken, sidebar entry gone), or a new admin controller appears without
# being listed here and in the document, this test fails. Every admin surface is gated by User#developer?
# (BILLIE_ADMIN_OWNER_IDS); everyone else gets 404.
class AdminFeatureInventoryTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include AdminTestHelpers
  include CommunitySupportHelpers

  # name => GET path (no params needed). Keep in step with the inventory document.
  ADMIN_PAGES = {
    "Support Admin home" => "/supportadmin",
    "Account Data Sync" => "/supportadmin/account-sync",
    "Community" => "/supportadmin/community",
    "AI catalog" => "/supportadmin/ai",
    "Payment methods" => "/supportadmin/payment-methods",
    "Login History" => "/supportadmin/login-history",
    "Login History search" => "/supportadmin/login-history/search",
    "Login History export (CSV)" => "/supportadmin/login-history/export",
    "AI Insight Metrics" => "/supportadmin/insight-metrics",
    "Command Intelligence" => "/supportadmin/command-intelligence",
    "Billie Credits review" => "/supportadmin/credits",
    "Billie Credits policies" => "/supportadmin/credits/policies",
    "Billie Credits reconciliation (JSON)" => "/supportadmin/credits/reconciliation",
    "Billie Credits analytics (JSON)" => "/supportadmin/credits/analytics",
    "Demo Data Studio" => "/demo-studio"
  }.freeze

  # Pages that exist only in files another session may not have committed yet: checked only when the route is
  # present and its table exists in the test schema (name => [path, required table]).
  OPTIONAL_ADMIN_PAGES = {
    "Feedback triage" => ["/supportadmin/feedback", "feedback_reports"]
  }.freeze

  # Surfaces mounted behind `authenticate :user, ->(u) { u.developer? }`: signed-out and ordinary users are
  # redirected or refused, never served.
  MOUNTED_TOOLS = {
    "Sidekiq" => "/developers/sidekiq"
  }.freeze

  # Every controller under admin/ or demo_studio/ that owns a route.
  INVENTORIED_CONTROLLERS = %w[
    admin/account_sync admin/ai_catalog admin/billie_credits admin/command_intelligence admin/community
    admin/community_honors admin/community_support_accesses admin/community_users admin/home
    admin/insight_metrics admin/login_history admin/payment_methods
    demo_studio/contexts demo_studio/sessions demo_studio/verifications demo_studio/workspaces
  ].freeze
  OPTIONAL_CONTROLLERS = %w[admin/feedback_triage].freeze

  setup do
    @admin = create(:onboarded_user, usage_region: "US")
    @person = create(:onboarded_user, usage_region: "US")
  end

  def admin_pages
    pages = ADMIN_PAGES.dup
    OPTIONAL_ADMIN_PAGES.each do |name, (path, table)|
      pages[name] = path if route_exists?(path) && ActiveRecord::Base.connection.table_exists?(table)
    end
    pages
  end

  # Account Data Sync answers 422 ("requires a verified release database") when no release target is configured, as
  # in the test database; the administrator gate itself has passed. Everything else must be a 200.
  SUCCESS_STATUSES = {"Account Data Sync" => [200, 422]}.freeze

  def route_exists?(path)
    Rails.application.routes.recognize_path(path, method: :get)
    true
  rescue ActionController::RoutingError
    false
  end

  test "every inventoried admin page works for an administrator" do
    grant_admin!(@admin)
    sign_in @admin
    admin_pages.each do |name, path|
      get path
      follow_redirect! while response.redirect? && response.location.to_s.include?(path)
      assert_includes SUCCESS_STATUSES.fetch(name, [200]), response.status, "#{name} (#{path}) should render for an administrator"
    end
  end

  test "every inventoried admin page is 404 for an ordinary signed-in account" do
    grant_admin!(@admin)
    sign_in @person
    admin_pages.each do |name, path|
      get path
      assert_response :not_found, "#{name} (#{path}) must be 404 for an ordinary account"
    end
    MOUNTED_TOOLS.each do |name, path|
      get path
      assert_includes [302, 404], response.status, "#{name} (#{path}) must not serve an ordinary account"
    end
  end

  test "signed-out visitors reach no admin page" do
    grant_admin!(@admin)
    admin_pages.each do |name, path|
      get path
      assert_includes [302, 401, 404], response.status, "#{name} (#{path}) signed out"
    end
  end

  test "Avo and Sidekiq are reachable by an administrator and refused to others" do
    paths = MOUNTED_TOOLS.dup
    paths["Avo"] = Avo.configuration.root_path if defined?(Avo::Engine)
    grant_admin!(@admin)
    sign_in @admin
    paths.each do |name, path|
      get path
      follow_redirect! while response.redirect? && response.location.to_s.include?(path)
      assert_response :success, "#{name} (#{path}) for an administrator"
    end
    sign_out @admin
    sign_in @person
    paths.each do |name, path|
      get path
      assert_includes [302, 404], response.status, "#{name} (#{path}) for an ordinary account"
    end
  end

  test "the administrator sees the Demo Data Studio sidebar entry and an ordinary user does not" do
    grant_admin!(@admin)
    sign_in @admin
    get finance_dashboard_path
    assert_response :success
    assert_select "#module-nav a#demo-studio-nav[href='#{demo_studio_root_path}']"
    sign_out @admin
    sign_in @person
    get finance_dashboard_path
    assert_response :success
    assert_select "#demo-studio-nav", 0
  end

  # Every completed admin page is reachable from the interface (AdminNavigationHelper): the Support Admin sidebar
  # on every admin page, and a home card. A page missing here was reachable only by typing its URL.
  NAVIGATION = {
    "Support Admin home" => "/supportadmin",
    "Community" => "/supportadmin/community",
    "Account Data Sync" => "/supportadmin/account-sync",
    "AI catalog" => "/supportadmin/ai",
    "Payment methods" => "/supportadmin/payment-methods",
    "Login History" => "/supportadmin/login-history",
    "AI Insight Metrics" => "/supportadmin/insight-metrics",
    "Billie Credits review" => "/supportadmin/credits",
    "Command Intelligence" => "/supportadmin/command-intelligence",
    "Demo Data Studio" => "/demo-studio"
  }.freeze

  def navigation
    nav = NAVIGATION.dup
    nav["Feedback triage"] = "/supportadmin/feedback" if admin_pages.key?("Feedback triage")
    nav
  end

  test "every completed admin page is in the Support Admin sidebar on every admin page" do
    grant_admin!(@admin)
    sign_in @admin
    [admin_root_path, "/supportadmin/login-history", "/supportadmin/insight-metrics"].each do |page|
      get page
      assert_response :success
      navigation.each do |name, href|
        assert_select "nav.bw-nav a.bw-nav-link[href='#{href}']", {minimum: 1}, "#{name} missing from the Support Admin sidebar on #{page}"
      end
    end
  end

  test "every admin page other than the overview has a Support Admin home card" do
    grant_admin!(@admin)
    sign_in @admin
    get admin_root_path
    navigation.except("Support Admin home").each do |name, href|
      assert_select "a.bw-admin-home-card[href='#{href}']", {minimum: 1}, "#{name} has no Support Admin home card"
    end
  end

  test "every navigation entry is an inventoried admin page" do
    assert_empty navigation.values - admin_pages.values, "navigation links a page the inventory does not test"
  end

  test "with BILLIE_ADMIN_OWNER_IDS empty the same account gets 404 on Support Admin and Demo Data Studio" do
    # Documents the 2026-12-04 Production regression: the env var was missing, so nobody was an administrator.
    grant_admin!(@admin)
    sign_in @admin
    get "/supportadmin"
    assert_response :success
    get "/demo-studio"
    assert_response :success

    with_env("BILLIE_ADMIN_OWNER_IDS" => "") do
      refute @admin.reload.developer?
      get "/supportadmin"
      assert_response :not_found
      get "/demo-studio"
      assert_response :not_found
      get finance_dashboard_path
      assert_select "#demo-studio-nav", 0
    end
  end

  test "every admin or demo studio controller with a route is inventoried" do
    found = Rails.application.routes.routes.filter_map { |route| route.defaults[:controller] }
      .select { |controller| controller.start_with?("admin/", "demo_studio/") }.uniq.sort
    known = INVENTORIED_CONTROLLERS + OPTIONAL_CONTROLLERS

    assert_empty found - known, "New admin controller(s) with routes: add them to INVENTORIED_CONTROLLERS and docs/operations/ADMIN_FEATURE_INVENTORY.md"
    assert_empty INVENTORIED_CONTROLLERS - found, "Inventoried admin controller(s) lost their routes (page removed?)"
    INVENTORIED_CONTROLLERS.each do |controller|
      assert Object.const_defined?("#{controller.camelize}Controller"), "#{controller} controller class is missing"
    end
  end

  test "the inventoried pages route to the documented controllers" do
    {"/supportadmin" => "admin/home", "/supportadmin/login-history" => "admin/login_history",
     "/supportadmin/insight-metrics" => "admin/insight_metrics", "/supportadmin/command-intelligence" => "admin/command_intelligence",
     "/supportadmin/credits" => "admin/billie_credits", "/demo-studio" => "demo_studio/workspaces"}.each do |path, controller|
      assert_equal controller, Rails.application.routes.recognize_path(path, method: :get)[:controller], path
    end
  end
end
