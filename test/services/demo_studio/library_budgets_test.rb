require "test_helper"

# Library budgets apply from their start_month: a later row supersedes an earlier one for the same category
# and period (Demo Data Studio A-3: D1 had both Rent 1425 from 2021-12 and Rent 1850 from 2024-09).
class DemoStudio::LibraryBudgetsTest < ActiveSupport::TestCase
  test "D1 imports one Rent budget, the one in force at as_of" do
    admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    workspace = DemoStudio::Workspaces.build(owner: admin, params: {profile_key: "library:D1", months: 3})
    workspace.save!
    DemoStudio::Workspaces.provision_user!(workspace, owner: admin)
    DemoStudio::LibraryImporter.new(workspace).call
    assert workspace.reload.ready?, workspace.error
    budgets = Finance::Budget.where(user_id: workspace.workspace_user_id)
    assert_equal [BigDecimal("1850")], budgets.where(category: "Rent").pluck(:amount)
    assert_equal budgets.count, budgets.distinct.count(:category), "one budget per category and period"
  end
end
