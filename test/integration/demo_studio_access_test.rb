require "test_helper"
require "support/community_support_helpers"

# Demo Data Studio is visible and usable for administrators only (the admin rule of every admin page, no emailed
# binding or second factor); everyone else sees nothing and gets 404, and ordinary product pages are unchanged.
class DemoStudioAccessTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US")
    @person = create(:onboarded_user, usage_region: "US")
    @workspace = DemoStudio::Workspace.create!(owner_user_id: @admin.id, owner_finance_uid: @admin.finance_owner_uid, name: "W", profile_key: "stable_household",
      seed: 1, months: 3, base_currency: "USD", status: "pending")
  end

  def studio_requests
    [[:get, demo_studio_root_path], [:post, demo_studio_workspaces_path], [:get, demo_studio_workspace_path(@workspace)],
      [:post, reset_demo_studio_workspace_path(@workspace)], [:post, open_demo_studio_workspace_path(@workspace)],
      [:post, evaluate_demo_studio_workspace_path(@workspace)], [:post, activate_demo_studio_workspace_path(@workspace)],
      [:get, ground_truth_demo_studio_workspace_path(@workspace)], [:delete, demo_studio_workspace_path(@workspace)],
      [:post, demo_studio_verification_path], [:get, demo_studio_verification_link_path(token: "x")],
      [:post, demo_studio_confirm_verification_path], [:post, demo_studio_return_path]]
  end

  def assert_all_not_found
    studio_requests.each do |verb, path|
      public_send(verb, path)
      assert_response :not_found, "#{verb.upcase} #{path}"
    end
    assert DemoStudio::Workspace.exists?(@workspace.id)
  end

  test "signed-out visitors get 404 everywhere" do
    assert_all_not_found
  end

  test "an ordinary account sees no sidebar entry, gets 404, and keeps every normal page" do
    sign_in @person
    get finance_dashboard_path
    assert_response :success
    assert_select "#demo-studio-nav", 0
    refute_includes response.body, "Demo Data Studio"
    assert_select "#module-nav a[href='#{finance_settings_path}']"
    %w[finance_transactions finance_accounts finance_forecast finance_budgets finance_fixed_assets finance_ledger_report finance_insights finance_statements finance_receipts finance_data_management].each do |route|
      get public_send("#{route}_path")
      assert_response :success, route
      assert_select "#demo-studio-nav", 0
    end
    assert_all_not_found
  end

  test "the official address without an administrator listing gets nothing" do
    sign_in @admin
    get finance_dashboard_path
    assert_select "#demo-studio-nav", 0
    assert_all_not_found
  end

  test "a listed administrator sees the entry after Data Management and has access at once" do
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      sign_in @admin
      get finance_dashboard_path
      assert_select "#module-nav a#demo-studio-nav[href='#{demo_studio_root_path}']"
      links = css_select("#module-nav a").map { |link| link["href"] }
      assert links.index(demo_studio_root_path) < links.index(finance_settings_path), "before Settings"
      if (data = links.index(finance_data_management_path))
        assert_equal data + 1, links.index(demo_studio_root_path), "right after Data Management"
      end
      get demo_studio_root_path
      assert_response :success
      assert_select "#demo-studio-form"
      assert_select "form[action='#{demo_studio_verification_path}']", 0
      get demo_studio_workspace_path(@workspace)
      assert_response :success
      refute DemoStudio::Operator.exists?, "no emailed binding is needed"
    end
  end

  test "the legacy emailed binding never claims to have sent mail when delivery is suspended" do
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid, "BILLIE_MAIL_DELIVERY" => "suspended") do
      sign_in @admin
      DemoStudio::Access.stub :authorized?, false do
        assert_no_difference -> { ActionMailer::Base.deliveries.size } do
          post demo_studio_verification_path
        end
      end
      assert_redirected_to demo_studio_root_path
      assert_equal I18n.t("billie.demo_studio.verify.unavailable"), flash[:alert]
      assert_nil flash[:notice]
    end
  end
end
