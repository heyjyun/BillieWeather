require "test_helper"
require "support/community_support_helpers"

# Demo Data Studio uses the administrator rule of every admin page (owner policy 2026-12-01, DemoStudio::Access):
# a signed-in account listed in BILLIE_ADMIN_OWNER_IDS. No emailed binding, no second factor.
class DemoStudio::AccessTest < ActiveSupport::TestCase
  include CommunitySupportHelpers

  setup { @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US") }

  test "a listed administrator is authorized without any binding or second factor" do
    refute @admin.otp_required_for_login
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      assert DemoStudio::Access.eligible?(@admin)
      assert DemoStudio::Access.authorized?(@admin)
    end
    refute DemoStudio::Operator.exists?
  end

  test "the address alone grants nothing, and neither does an unlisted account" do
    refute DemoStudio::Access.authorized?(@admin)
    other = create(:onboarded_user, usage_region: "US")
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) { refute DemoStudio::Access.authorized?(other) }
    refute DemoStudio::Access.authorized?(nil)
  end

  test "moving another account onto the address does not authorize it" do
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      @admin.update_columns(email: "former-admin@example.com")
      impostor = create(:onboarded_user, usage_region: "US")
      impostor.update_columns(email: DemoStudio::Access::EMAIL)
      refute DemoStudio::Access.authorized?(impostor.reload)
      assert DemoStudio::Access.authorized?(@admin.reload), "access follows the immutable owner id"
    end
  end

  test "synthetic workspace users are never eligible, even if listed" do
    workspace_user = create(:onboarded_user, email: "ws-x@#{DemoStudio::Workspaces::DOMAIN}", usage_region: "US")
    assert DemoStudio::Workspaces.synthetic?(workspace_user)
    with_env("BILLIE_ADMIN_OWNER_IDS" => workspace_user.finance_owner_uid) do
      refute DemoStudio::Access.eligible?(workspace_user)
      refute DemoStudio::Access.authorized?(workspace_user)
    end
  end
end
