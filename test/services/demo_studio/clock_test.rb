require "test_helper"

# DemoStudio::Clock: a Demo workspace is shown as of its as_of, so "this month" views are not empty the day after
# the library's as_of (2026-11-30). Ordinary accounts keep the real date.
class DemoStudio::ClockTest < ActiveSupport::TestCase
  setup do
    @operator = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    @workspace = DemoStudio::Workspace.create!(owner: @operator, owner_finance_uid: @operator.finance_owner_uid, name: "D1 Library",
      profile_key: "library:D1", seed: 1, months: 2, base_currency: "USD", as_of: Date.new(2026, 11, 30), status: "ready")
    @synthetic = DemoStudio::Workspaces.provision_user!(@workspace, owner: @operator)
  end

  test "a workspace's synthetic user lives on the workspace's as_of" do
    travel_to Time.utc(2026, 12, 15, 12) do
      assert_equal Date.new(2026, 11, 30), @synthetic.finance_today
      assert_equal Date.new(2026, 11, 30), User.find(@synthetic.id).finance_today
    end
  end

  test "ordinary accounts, the operator included, keep the real date" do
    travel_to Time.utc(2026, 12, 15, 12) do
      assert_equal Date.new(2026, 12, 15), @operator.finance_today
      assert_equal Date.new(2026, 12, 15), create(:onboarded_user, time_zone: "UTC").finance_today
    end
  end

  test "a synthetic user whose workspace has no as_of falls back to the real date" do
    @workspace.update_columns(as_of: nil)
    travel_to Time.utc(2026, 12, 15, 12) do
      assert_equal Date.new(2026, 12, 15), User.find(@synthetic.id).finance_today
    end
  end

  test "the Overview's default month in a Demo workspace is the as_of month" do
    travel_to Time.utc(2026, 12, 15, 12) do
      assert_equal Date.new(2026, 11, 1), User.find(@synthetic.id).finance_today.beginning_of_month
    end
  end
end
