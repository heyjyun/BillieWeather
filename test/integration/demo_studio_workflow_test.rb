require "test_helper"

# The whole Demo Data Studio workflow from the browser: generate, preview, evaluate, open the workspace in the
# real product, return, reset, download the ground truth, delete.
class DemoStudioWorkflowTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    DemoStudio::Access.bind!(@admin, DemoStudio::Access.bind_token(@admin))
    @person = create(:onboarded_user, usage_region: "US")
    sign_in @admin
  end

  test "generate, preview, evaluate, switch in and out, reset, export and delete" do
    get demo_studio_root_path
    assert_response :success
    assert_select "#demo-studio-nav.is-active"

    post demo_studio_workspaces_path, params: {workspace: {profile_key: "freelancer_volatile", months: 4, seed: 99, base_currency: "USD", currencies: ["GBP"]}}
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    assert_redirected_to demo_studio_workspace_path(workspace)
    assert workspace.ready?, workspace.error
    assert workspace.active?
    assert workspace.consistency["passed"]
    assert workspace.evaluation["cash_flow"].present?
    follow_redirect!
    assert_select "#ds-consistency"
    assert_select "#ds-cash"
    assert_select "#ds-receivables"

    post evaluate_demo_studio_workspace_path(workspace)
    assert_redirected_to demo_studio_workspace_path(workspace, anchor: "evaluation")

    get ground_truth_demo_studio_workspace_path(workspace)
    assert_response :success
    payload = JSON.parse(response.body)
    assert_equal "demo-studio-ground-truth-v1", payload.dig("ground_truth", "dataset")
    assert_equal 99, payload.dig("workspace", "seed")

    synthetic = workspace.workspace_user
    post open_demo_studio_workspace_path(workspace)
    assert_redirected_to finance_dashboard_path
    follow_redirect!
    assert_response :success
    assert_select "form[action='#{demo_studio_return_path}']"
    assert_select "#demo-studio-nav", 0
    get finance_transactions_path
    assert_response :success
    get demo_studio_root_path
    assert_response :not_found, "the synthetic user is never authorized"

    post demo_studio_return_path
    assert_redirected_to demo_studio_workspace_path(workspace)
    get demo_studio_root_path
    assert_response :success

    post reset_demo_studio_workspace_path(workspace), params: {seed: 5}
    workspace.reload
    assert workspace.ready?
    assert_equal 5, workspace.seed
    assert_nil User.find_by(id: synthetic.id), "the previous synthetic user is gone"

    second = workspace.workspace_user
    delete demo_studio_workspace_path(workspace)
    assert_redirected_to demo_studio_root_path
    refute DemoStudio::Workspace.exists?(workspace.id)
    assert_nil User.find_by(id: second.id)
    assert User.exists?(@person.id)
  end

  test "a return ticket only works for the workspace it was issued for" do
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "overextended", months: 2, seed: 1}}
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    post open_demo_studio_workspace_path(workspace)
    # Another synthetic user (not this workspace's) cannot use the ticket.
    other = create(:onboarded_user, email: "ws-other@#{DemoStudio::Workspaces::DOMAIN}", usage_region: "US")
    sign_in other
    post demo_studio_return_path
    assert_response :not_found
  end

  test "an ordinary account cannot open, reset or delete the operator's workspace" do
    post demo_studio_workspaces_path, params: {workspace: {profile_key: "overextended", months: 2, seed: 3}}
    workspace = DemoStudio::Workspace.owned_by(@admin).last
    sign_in @person
    post open_demo_studio_workspace_path(workspace)
    assert_response :not_found
    delete demo_studio_workspace_path(workspace)
    assert_response :not_found
    assert DemoStudio::Workspace.exists?(workspace.id)
    get finance_dashboard_path
    assert_response :success
  end
end
