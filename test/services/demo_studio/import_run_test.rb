require "test_helper"
require "support/admin_test_helpers"

# DemoStudio::ImportRun: a library import in committed, resumable steps. It is never "ready" before its last
# import step, resumes after a failed or interrupted step without writing anything twice, can be cancelled,
# runs one worker at a time, and checks the operator at every step.
class DemoStudio::ImportRunTest < ActiveSupport::TestCase
  include AdminTestHelpers

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    grant_admin!(@admin)
    DemoStudio::Access.bind!(@admin, DemoStudio::Access.bind_token(@admin))
  end

  def workspace(key = "library:D4", months: 3)
    ws = DemoStudio::Workspaces.build(owner: @admin, params: ActionController::Parameters.new(profile_key: key, months: months))
    ws.save!
    DemoStudio::Workspaces.provision_user!(ws, owner: @admin)
    ws
  end

  def rows(ws) = Finance::Transaction.where(user_id: ws.workspace_user_id).count

  test "a run imports in steps, is never ready before its last import step, then evaluates" do
    ws = workspace
    run = DemoStudio::ImportRun.enqueue!(ws, operator: @admin)
    assert_equal "pending", ws.reload.status
    assert_equal "queued", run.status.dig("import", "state")
    stages = []
    20.times do
      status = DemoStudio::ImportRun.new(ws.reload).work!(budget: 0)
      stages << status.dig("import", "stage")
      ready = ws.reload.ready?
      assert_equal ready, %w[evaluate done].include?(status.dig("import", "stage")), "ready only after the last import step (#{stages.inspect})"
      break if status.dig("import", "state") == "succeeded"
    end
    assert_includes stages, "statements"
    assert_includes stages, "finalize"
    status = DemoStudio::ImportRun.new(ws.reload).status
    assert_equal "succeeded", status.dig("import", "state")
    assert status.dig("import", "complete")
    assert ws.consistency["passed"], ws.consistency["checks"].reject { |check| check["passed"] }.inspect
    assert ws.evaluation["classification"]["scored"].positive?
    assert Finance::ReceivableInvoice.where(user_id: ws.workspace_user_id).exists?
  end

  test "a failing step rolls back, is retried from its checkpoint, and nothing is written twice" do
    reference = workspace("library:D2", months: 2)
    DemoStudioGenerateJob.perform_now(reference.id, @admin.id)
    expected = rows(reference.reload)
    DemoStudio::Workspaces.delete!(reference)

    ws = workspace("library:D2", months: 2)
    DemoStudio::ImportRun.enqueue!(ws, operator: @admin)
    failures = 0
    original = Finance::Ledger.instance_method(:bulk)
    Finance::Ledger.define_method(:bulk) do |&block|
      if failures.zero?
        failures += 1
        original.bind_call(self) { block.call }
        raise ActiveRecord::StatementInvalid, "synthetic connection loss"
      end
      original.bind_call(self, &block)
    end
    begin
      status = DemoStudio::ImportRun.new(ws.reload).work!(budget: nil)
    ensure
      Finance::Ledger.define_method(:bulk, original)
    end
    assert_equal 1, failures
    assert_equal "succeeded", status.dig("import", "state")
    assert_equal expected, rows(ws.reload)
    assert ws.consistency["passed"], ws.consistency["checks"].reject { |check| check["passed"] }.inspect
  end

  test "a step that keeps failing fails the run; retry continues from the checkpoint" do
    ws = workspace("library:D2", months: 2)
    DemoStudio::ImportRun.enqueue!(ws, operator: @admin)
    original = Finance::Ledger.instance_method(:bulk)
    Finance::Ledger.define_method(:bulk) { |&| raise ActiveRecord::StatementInvalid, "synthetic outage" }
    begin
      status = DemoStudio::ImportRun.new(ws.reload).work!(budget: nil)
    ensure
      Finance::Ledger.define_method(:bulk, original)
    end
    assert_equal "failed", status.dig("import", "state")
    assert_equal DemoStudio::ImportRun::MAX_ATTEMPTS, status.dig("import", "attempts")
    assert_equal "ledger", status.dig("import", "stage")
    assert_equal "failed", ws.reload.status
    assert_match "synthetic outage", status.dig("import", "error")
    statements = Finance::Statement.where(user_id: ws.workspace_user_id).count
    assert statements.positive?, "the committed statement steps stay"

    DemoStudio::ImportRun.new(ws).retry!
    status = DemoStudio::ImportRun.new(ws.reload).work!(budget: nil)
    assert_equal "succeeded", status.dig("import", "state")
    assert_equal statements, Finance::Statement.where(user_id: ws.workspace_user_id).count
    assert ws.reload.consistency["passed"]
  end

  test "cancel stops between steps and the workspace is never shown as complete" do
    ws = workspace
    DemoStudio::ImportRun.enqueue!(ws, operator: @admin)
    DemoStudio::ImportRun.new(ws.reload).work!(budget: 0)
    status = DemoStudio::ImportRun.new(ws.reload).cancel!
    assert_equal "cancelled", status.dig("import", "state")
    assert_not status.dig("import", "complete")
    assert_equal "failed", ws.reload.status
    assert_equal "cancelled", DemoStudio::ImportRun.new(ws).work!.dig("import", "state"), "a cancelled run does no more work"
  end

  test "one worker at a time, idempotent enqueue, refuses a populated workspace" do
    ws = workspace
    first = DemoStudio::ImportRun.enqueue!(ws, operator: @admin).record["id"]
    assert_equal first, DemoStudio::ImportRun.enqueue!(ws.reload, operator: @admin).record["id"]
    ws.update_columns(summary: ws.summary.merge("import" => ws.summary["import"].merge("lease_until" => 1.minute.from_now.utc.iso8601)))
    assert_raises(DemoStudio::ImportRun::Busy) { DemoStudio::ImportRun.new(ws.reload).work! }
    ws.update_columns(summary: ws.summary.merge("import" => ws.summary["import"].merge("lease_until" => nil)))
    DemoStudio::ImportRun.new(ws.reload).work!(budget: nil)
    assert ws.reload.ready?
    assert_raises(DemoStudio::Generator::Failed) { DemoStudio::ImportRun.enqueue!(ws, operator: @admin) }
  end

  test "the operator is checked at every step" do
    ws = workspace
    DemoStudio::ImportRun.enqueue!(ws, operator: @admin)
    DemoStudio::ImportRun.new(ws.reload).work!(budget: 0)
    ENV["BILLIE_ADMIN_OWNER_IDS"] = "" # no longer an administrator
    status = DemoStudio::ImportRun.new(ws.reload).work!(budget: nil)
    assert_equal "failed", status.dig("import", "state")
    assert_match "no longer authorized", status.dig("import", "error")
  end

  test "a workspace the old synchronous import left generating is reported failed, never complete" do
    ws = workspace
    ws.update_columns(status: "generating", updated_at: 2.hours.ago)
    status = DemoStudio::ImportRun.new(ws).status
    assert_equal "failed", status.dig("import", "state")
    assert_equal "interrupted", status.dig("import", "stage")
    assert_not status.dig("import", "complete")
    assert_equal "failed", ws.reload.status
  end
end
