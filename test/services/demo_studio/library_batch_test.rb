require "test_helper"
require "support/admin_test_helpers"

# DemoStudio::LibraryBatch: the operator's library import from a shell (Production preparation) uses the Studio's
# own steps, keeps ready workspaces, resets stuck ones, and never touches anyone else.
class DemoStudio::LibraryBatchTest < ActiveSupport::TestCase
  include AdminTestHelpers

  setup do
    @operator = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    grant_admin!(@operator)
    @person = create(:onboarded_user, usage_region: "US")
    @person.finance_bank_accounts.create!(manual: true, name: "Someone Else Checking", account_type: "checking", currency: "USD", opening_balance: "10.00")
  end

  test "imports, keeps a ready workspace, and resets a stuck one" do
    before = DemoStudio::Isolation.fingerprint(@person)
    first = DemoStudio::LibraryBatch.new(@operator).import!(%w[D1]).first
    assert_equal ["created", "ready"], [first.action, first.state], first.error
    workspace = DemoStudio::Workspace.find(first.workspace_id)
    assert_operator first.counts[:transactions], :>, 1000
    assert_equal 1, Finance::Budget.where(user_id: workspace.workspace_user_id, category: "Rent").count

    kept = DemoStudio::LibraryBatch.new(@operator).import!(%w[library:D1]).first
    assert_equal ["kept", workspace.workspace_user_id], [kept.action, workspace.reload.workspace_user_id]

    # Left "generating" by the old synchronous import (as D3/D4 were in Production): reset and imported again.
    old_user_id = workspace.workspace_user_id
    workspace.update_columns(status: "generating", summary: workspace.summary.except("import"))
    reset = DemoStudio::LibraryBatch.new(@operator).import!(%w[D1]).first
    assert_equal ["reset", "ready"], [reset.action, reset.state], reset.error
    assert_not User.exists?(old_user_id)
    assert_equal first.counts, reset.counts
    assert_equal 1, DemoStudio::Workspace.owned_by(@operator).where(profile_key: "library:D1").count
    assert_equal before, DemoStudio::Isolation.fingerprint(@person)
  end

  test "refuses an operator who is not an authorized administrator" do
    assert_raises(ArgumentError) { DemoStudio::LibraryBatch.new(@person) }
  end
end
