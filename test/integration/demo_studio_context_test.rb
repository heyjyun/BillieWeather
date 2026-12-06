require "test_helper"
require "support/billie_method_stub"
require "support/admin_test_helpers"

# Demo Data Studio's workspace switcher (DemoStudio::Context, DemoStudio::DataContext): the operator stays signed
# in as admin@ while every finance module reads and writes the selected Demo workspace's synthetic user only.
class DemoStudioContextTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub
  include AdminTestHelpers

  PRODUCT_PAGES = %i[finance_dashboard_path finance_transactions_path finance_accounts_path finance_fixed_assets_path finance_budgets_path
    finance_recurring_rules_path finance_ledger_report_path finance_report_path finance_forecast_path finance_insights_path finance_statements_path
    finance_receipts_path finance_categories_path finance_reconciliation_path finance_activity_path finance_add_sync_path finance_data_management_path
    finance_tax_preparation_path finance_settings_path].freeze

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, nickname: "Admin", usage_region: "US", time_zone: "UTC")
    # Demo Data Studio is for administrators (User#developer?, owner policy 2026-12-01); no emailed binding.
    grant_admin!(@admin)
    @person = create(:onboarded_user, usage_region: "US")
    @admin_account = @admin.finance_bank_accounts.create!(manual: true, name: "Admin Personal Vault", account_type: "checking", currency: "USD", opening_balance: "1234.56")
    @person_account = @person.finance_bank_accounts.create!(manual: true, name: "Someone Else Checking", account_type: "checking", currency: "USD", opening_balance: "10.00")
    sign_in @admin
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D4", months: 2}}
    @d4 = DemoStudio::Workspace.owned_by(@admin).find_by!(profile_key: "library:D4")
    assert @d4.ready?, @d4.error
    @d4_user = @d4.workspace_user
    @d4_account = Finance::BankAccount.where(user_id: @d4_user.id).order(:id).first
  end

  def select_workspace(workspace, return_to: nil)
    post demo_studio_context_path, params: {workspace_id: workspace.to_param, return_to: return_to}.compact
  end

  def isolation_snapshot
    {admin: DemoStudio::Isolation.fingerprint(@admin), person: DemoStudio::Isolation.fingerprint(@person)}
  end

  test "switching keeps admin@ signed in and shows the workspace across every module" do
    before = isolation_snapshot
    select_workspace(@d4)
    assert_redirected_to finance_dashboard_path
    follow_redirect!
    assert_response :success
    assert_select "#workspace-switcher[data-context=demo] #workspace-switcher-name", text: @d4.name
    assert_select "#demo-workspace-banner"
    assert_select ".bw-account-trigger small", text: @admin.email # Multi-Account 1.0 selector
    assert_select "#demo-studio-nav", 1
    assert_select "#dashboard-greeting", text: /Admin/
    # The Overview's browser-side preferences (period choice) are keyed by the data owner.
    assert_includes response.body, @d4_user.finance_owner_uid
    assert_not_includes response.body, @admin.finance_owner_uid.to_s

    PRODUCT_PAGES.each do |page|
      get public_send(page)
      assert_response :success, "#{page} in the Demo workspace"
      assert_not_includes response.body, "Admin Personal Vault", "#{page} must not show the operator's personal data"
      assert_not_includes response.body, "Someone Else Checking", "#{page} must not show another person's data"
    end
    get finance_accounts_path
    assert_includes response.body, ERB::Util.html_escape(@d4_account.name)
    if Finance::Receivables.enabled?
      get finance_receivables_path
      assert_response :success
    end

    # Demo Data Studio stays usable without changing accounts.
    get demo_studio_root_path
    assert_response :success
    get demo_studio_workspace_path(@d4)
    assert_response :success
    assert_equal before, isolation_snapshot, "browsing changes nobody's records"
  end

  test "writes, the command bar and the assistant run in the selected workspace only" do
    before = isolation_snapshot
    select_workspace(@d4)
    budgets = Finance::Budget.where(user_id: @d4_user.id).count
    post finance_budgets_path, params: {budget: {period: Finance::Domain::BUDGET_PERIODS.first, scope: "total", amount: "4321", alert_percent: 80}}
    assert_redirected_to finance_budgets_path
    assert_equal budgets + 1, Finance::Budget.where(user_id: @d4_user.id).count
    assert_equal 0, Finance::Budget.where(user_id: @admin.id).count
    assert Finance::AuditEvent.where(user_id: @d4_user.id, action: "create").exists?

    get finance_command_context_path, as: :json
    assert_response :success
    assert_equal Finance::SmartCommand::Executor.tenant_for(@d4_user), response.parsed_body["tenant"]
    get finance_billie_command_registry_path, as: :json
    assert_response :success

    get finance_assistant_path, as: :json
    assert_includes [200, 404], response.status
    assert_equal before, isolation_snapshot, "the operator's and other people's records are unchanged"

    # Back in the Personal Workspace the same pages show admin@'s own data again.
    delete demo_studio_context_path
    get finance_accounts_path
    assert_includes response.body, "Admin Personal Vault"
    assert_not_includes response.body, ERB::Util.html_escape(@d4_account.name)
    get finance_command_context_path, as: :json
    assert_equal Finance::SmartCommand::Executor.tenant_for(@admin), response.parsed_body["tenant"]
  end

  test "switching between two Demo workspaces and back; stays on the same page" do
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D7", months: 1}}
    d7 = DemoStudio::Workspace.owned_by(@admin).find_by!(profile_key: "library:D7")
    assert d7.ready?, d7.error
    select_workspace(@d4, return_to: finance_budgets_path)
    assert_redirected_to finance_budgets_path
    select_workspace(d7, return_to: finance_accounts_path)
    assert_redirected_to finance_accounts_path
    follow_redirect!
    assert_select "#workspace-switcher-name", text: d7.name
    assert_select "#workspace-option-#{@d4.id}"
    assert_select "#workspace-option-personal"
    assert_not_includes response.body, ERB::Util.html_escape(@d4_account.name)
    select_workspace(@d4, return_to: "https://evil.example/")
    assert_redirected_to finance_dashboard_path, "only same-site product pages are kept"
  end

  test "account-level actions stay on admin@ and device links are refused" do
    select_workspace(@d4)
    patch nickname_finance_settings_path, params: {user: {nickname: "Operator"}}
    assert_equal "Operator", @admin.reload.nickname
    assert_not_equal "Operator", @d4_user.reload.nickname
    get finance_settings_category_path("account")
    assert_response :success
    assert_includes response.body, @admin.email
    assert_not_includes response.body, @d4_user.email

    patch finance_settings_path, params: {user: {usage_region: "CA"}}
    assert_equal "CA", @admin.reload.usage_region

    patch database_name_finance_settings_path, params: {user: {cloud_database_name: "Demo"}}
    assert_redirected_to finance_dashboard_path
    assert_nil @d4_user.reload.cloud_database_name

    get finance_settings_category_path("privacy")
    assert_response :success
    assert_select "#privacy-account-demo-context"
    delete user_registration_path, params: {user: {confirm_email: @admin.email}}
    assert_response :see_other
    assert User.exists?(@admin.id), "account deletion is refused while a Demo workspace is shown"

    get demo_studio_root_path
    assert_response :success
  end

  test "a selection never outlives its operator, access or workspace" do
    select_workspace(@d4)
    # Another account signing in on this browser never inherits the selection.
    sign_in @person
    get finance_accounts_path
    assert_includes response.body, "Someone Else Checking"
    assert_not_includes response.body, ERB::Util.html_escape(@d4_account.name)
    assert_select "#workspace-switcher", 0
    post demo_studio_context_path, params: {workspace_id: @d4.to_param}
    assert_response :not_found

    sign_in @admin
    select_workspace(@d4)
    # Revoked access (whatever DemoStudio::Access's policy is) falls back to the Personal Workspace.
    stub_method(DemoStudio::Access, :authorized?, false) do
      get finance_accounts_path
    end
    assert_includes response.body, "Admin Personal Vault", "revoked access falls back to the Personal Workspace"

    get finance_accounts_path
    assert_select "#demo-workspace-banner", 0, "the dropped selection is not restored"
    select_workspace(@d4)
    delete demo_studio_workspace_path(@d4)
    get finance_accounts_path
    assert_response :success
    assert_includes response.body, "Admin Personal Vault", "a deleted workspace falls back to the Personal Workspace"
  end

  test "only the operator's own ready workspaces can be selected" do
    foreign = DemoStudio::Workspace.create!(owner_user_id: @person.id, owner_finance_uid: @person.finance_owner_uid, profile_key: "overextended",
      name: "Not yours", seed: 1, months: 1, base_currency: "EUR", status: "pending")
    post demo_studio_context_path, params: {workspace_id: foreign.to_param}
    assert_response :not_found
    @d4.update!(status: "generating")
    select_workspace(@d4)
    assert_response :see_other
    get finance_accounts_path
    assert_select "#demo-workspace-banner", 0
  end
end
