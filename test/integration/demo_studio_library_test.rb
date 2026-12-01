require "test_helper"
require "support/admin_test_helpers"

# Importing the shipped synthetic library from the Studio page: each profile becomes its own isolated
# synthetic workspace whose balances, rows and receivables equal the library's, and nothing reaches the
# operator's or another person's records.
class DemoStudioLibraryTest < ActionDispatch::IntegrationTest
  include AdminTestHelpers
  include Devise::Test::IntegrationHelpers

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    grant_admin!(@admin)
    DemoStudio::Access.bind!(@admin, DemoStudio::Access.bind_token(@admin))
    @person = create(:onboarded_user, usage_region: "US")
    sign_in @admin
  end

  test "the Studio page lists D1-D7 for import" do
    get demo_studio_root_path
    assert_response :success
    %w[D1 D2 D3 D4 D5 D6 D7].each { |id| assert_select "#demo-studio-library-panel [data-library='#{id}'] input[type=submit]" }
    assert_select "#demo-studio-library-panel [data-library^='T']", 0
  end

  test "importing a profile with receivables and fixed assets reconciles to the library and stays isolated" do
    others = DemoStudio::Isolation.fingerprint(nil, except: User.where("email LIKE ?", "%@#{DemoStudio::Workspaces::DOMAIN}").select(:id))
    mine = DemoStudio::Isolation.fingerprint(@admin)
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D4", months: 3}}
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    assert_redirected_to demo_studio_workspace_path(workspace)
    assert workspace.ready?, workspace.error
    assert workspace.library?
    assert workspace.consistency["passed"], workspace.consistency["checks"].reject { |check| check["passed"] }.inspect
    assert workspace.consistency.dig("isolation", "operator_records_unchanged")
    user = workspace.workspace_user
    assert DemoStudio::Workspaces.synthetic?(user)
    assert_equal Date.new(2026, 11, 30), workspace.as_of
    assert_equal "2026-09-01", workspace.summary["start_on"]
    assert Finance::ReceivableInvoice.where(user_id: user.id).exists?
    assert Finance::FixedAsset.where(user_id: user.id).exists?
    assert_equal 0, Finance::Transaction.where(user_id: user.id).where("booked_on > ?", workspace.as_of).count
    assert_equal "D4", workspace.ground_truth.dig("library", "profile_id")
    assert workspace.evaluation["classification"]["scored"].positive?
    assert_equal mine, DemoStudio::Isolation.fingerprint(@admin)
    assert_equal others, DemoStudio::Isolation.fingerprint(nil, except: User.where("email LIKE ?", "%@#{DemoStudio::Workspaces::DOMAIN}").select(:id))

    follow_redirect!
    assert_select "#ds-classification"
    post reset_demo_studio_workspace_path(workspace)
    assert workspace.reload.ready?
    assert workspace.consistency["passed"]
    assert_not User.exists?(user.id), "reset replaces the synthetic user"
    delete demo_studio_workspace_path(workspace)
    assert_not DemoStudio::Workspace.exists?(workspace.id)
  end

  test "multi-currency ledger profile and the empty profile import" do
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D2", months: 2}}
    d2 = DemoStudio::Workspace.owned_by(@admin).last
    assert d2.ready?, d2.error
    assert d2.consistency["passed"], d2.consistency["checks"].reject { |check| check["passed"] }.inspect
    assert_equal %w[EUR GBP], d2.currencies.sort
    assert Finance::BankAccount.where(user_id: d2.workspace_user_id, currency: "GBP").exists?

    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D7"}}
    d7 = DemoStudio::Workspace.owned_by(@admin).last
    assert d7.ready?, d7.error
    assert_equal 0, Finance::Transaction.where(user_id: d7.workspace_user_id).count
    assert_equal "empty_profile", d7.evaluation["status"]
  end

  test "importing a profile again never duplicates it, and a retried import refuses to write twice" do
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D6", months: 2}}
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    assert workspace.ready?, workspace.error
    rows = Finance::Transaction.where(user_id: workspace.workspace_user_id).count
    assert_no_difference -> { DemoStudio::Workspace.count } do
      post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D6", months: 2}}
    end
    assert_redirected_to demo_studio_workspace_path(workspace)
    assert_raises(DemoStudio::Generator::Failed) { DemoStudioGenerateJob.perform_now(workspace.id, @admin.id) }
    assert_equal rows, Finance::Transaction.where(user_id: workspace.workspace_user_id).count
    post reset_demo_studio_workspace_path(workspace)
    workspace.reload
    assert workspace.ready?, workspace.error
    assert_equal 2, workspace.summary["history_months"]
    assert_equal rows, Finance::Transaction.where(user_id: workspace.workspace_user_id).count
  end

  test "the full 60-month history imports every bank row of the profile" do
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D6"}}
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    assert workspace.ready?, workspace.error
    assert workspace.consistency["passed"], workspace.consistency["checks"].reject { |check| check["passed"] }.inspect
    assert_equal 60, workspace.summary["history_months"]
    assert_equal 24, workspace.months
    assert_equal DemoStudio::Library.fetch("library:D6").counts["transactions_history"], workspace.summary["bank_rows"]
  end

  test "a holdout or unknown key is refused" do
    assert_no_difference -> { DemoStudio::Workspace.count } do
      post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:T1", months: 3}}
    end
    assert_response :unprocessable_entity
  end
end
