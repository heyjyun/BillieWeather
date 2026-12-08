require "test_helper"
require "support/admin_test_helpers"

# The Studio's import status API and its page-driven worker: a large import returns at once, continues through
# POST work, reports one consistent JSON status, and stays restricted to the authorized operator.
class DemoStudioImportRunTest < ActionDispatch::IntegrationTest
  include AdminTestHelpers
  include Devise::Test::IntegrationHelpers

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    grant_admin!(@admin)
    DemoStudio::Access.bind!(@admin, DemoStudio::Access.bind_token(@admin))
    sign_in @admin
  end

  def without_inline_work
    previous = DemoStudio::WorkspacesController::INLINE_BUDGET
    DemoStudio::WorkspacesController.send(:remove_const, :INLINE_BUDGET)
    DemoStudio::WorkspacesController.const_set(:INLINE_BUDGET, 0)
    yield
  ensure
    DemoStudio::WorkspacesController.send(:remove_const, :INLINE_BUDGET)
    DemoStudio::WorkspacesController.const_set(:INLINE_BUDGET, previous)
  end

  test "create returns before the import finishes; work continues it to ready; status is JSON" do
    without_inline_work { post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D4", months: 3}} }
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    assert_redirected_to demo_studio_workspace_path(workspace)
    assert_not workspace.reload.ready?, "one step ran in the request; the import is not complete"
    follow_redirect!
    assert_select "#demo-studio-import[data-state=running]"
    assert_select "script[src^='/demo-studio-import.js']"

    get import_demo_studio_workspace_path(workspace, format: :json)
    assert_response :success
    body = response.parsed_body
    assert_equal "running", body.dig("import", "state")
    assert_equal false, body.dig("import", "complete")
    assert_equal false, body.dig("workspace", "ready")

    state = nil
    10.times do
      post work_demo_studio_workspace_path(workspace, format: :json)
      assert_response :success
      state = response.parsed_body.dig("import", "state")
      break unless DemoStudio::ImportRun::ACTIVE.include?(state)
    end
    assert_equal "succeeded", state
    assert response.parsed_body.dig("import", "complete")
    assert workspace.reload.ready?
    assert workspace.consistency["passed"]
    get demo_studio_workspace_path(workspace)
    assert_select "#demo-studio-import script", 0
    assert_select "script[src^='/demo-studio-import.js']", 0
  end

  test "cancel, then Reset imports again; Reset waits while a request holds the import" do
    without_inline_work { post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D6", months: 2}} }
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    workspace.update_columns(summary: workspace.summary.merge("import" => workspace.summary["import"].merge("lease_until" => 1.minute.from_now.utc.iso8601)))
    post work_demo_studio_workspace_path(workspace, format: :json)
    assert_response :conflict
    user = workspace.workspace_user_id
    post reset_demo_studio_workspace_path(workspace)
    assert_equal user, workspace.reload.workspace_user_id, "no reset while the import is being written"

    post cancel_import_demo_studio_workspace_path(workspace, format: :json)
    assert_equal true, response.parsed_body.dig("import", "cancel_requested")
    workspace.update_columns(summary: workspace.summary.merge("import" => workspace.reload.summary["import"].merge("lease_until" => nil)))
    post work_demo_studio_workspace_path(workspace, format: :json)
    assert_equal "cancelled", response.parsed_body.dig("import", "state")
    assert_equal "failed", workspace.reload.status

    post reset_demo_studio_workspace_path(workspace)
    assert workspace.reload.ready?, workspace.error
    assert_not_equal user, workspace.workspace_user_id
  end

  test "only the authorized operator sees or drives an import" do
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "library:D7"}}
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    assert workspace.reload.ready?
    sign_out @admin
    sign_in create(:onboarded_user, usage_region: "US")
    get import_demo_studio_workspace_path(workspace, format: :json)
    assert_response :not_found
    post work_demo_studio_workspace_path(workspace, format: :json)
    assert_response :not_found
    post cancel_import_demo_studio_workspace_path(workspace, format: :json)
    assert_response :not_found
  end
end
