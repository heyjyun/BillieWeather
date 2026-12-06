require "test_helper"
require "support/admin_test_helpers"

# Generation through the product's own write paths: consistent, isolated, evaluated by the real engines.
class DemoStudio::GeneratorTest < ActiveSupport::TestCase
  include AdminTestHelpers

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US", time_zone: "UTC")
    grant_admin!(@admin)
    DemoStudio::Access.bind!(@admin, DemoStudio::Access.bind_token(@admin))
    @person = create(:onboarded_user, usage_region: "US")
    account = @person.finance_bank_accounts.create!(name: "Real Checking", account_type: "checking", currency: "USD", manual: true)
    Finance::Ledger.new(@person).create({kind: "expense", amount: "12.34", booked_on: Date.current.iso8601, account_id: account.id, category: "Groceries"}, actor: "user", origin: "manual")
  end

  def workspace(profile_key, months: 3, **params)
    workspace = DemoStudio::Workspaces.build(owner: @admin, params: {profile_key: profile_key, months: months, seed: 11}.merge(params))
    workspace.save!
    DemoStudio::Workspaces.provision_user!(workspace, owner: @admin)
    workspace
  end

  test "each profile generates a consistent workspace without touching any other account" do
    everyone_before = DemoStudio::Isolation.fingerprint(nil, except: [])
    person_before = DemoStudio::Isolation.fingerprint(@person)
    admin_before = DemoStudio::Isolation.fingerprint(@admin)
    created = DemoStudio::Profiles.keys.map do |key|
      ws = workspace(key)
      DemoStudio::Generator.new(ws).call
      assert ws.ready?, key
      assert ws.consistency["passed"], "#{key}: #{ws.consistency["checks"].reject { |check| check["passed"] }.inspect}"
      assert ws.consistency.dig("isolation", "operator_records_unchanged"), key
      assert ws.summary["transactions"].positive?
      ws
    end
    assert_equal person_before, DemoStudio::Isolation.fingerprint(@person)
    assert_equal admin_before, DemoStudio::Isolation.fingerprint(@admin)
    workspace_ids = created.map(&:workspace_user_id)
    assert_equal everyone_before, DemoStudio::Isolation.fingerprint(nil, except: workspace_ids), "rows of every non-workspace account are unchanged"
    Finance::Transaction.where(user_id: workspace_ids).find_each { |row| assert_includes workspace_ids, row.user_id }
    assert_equal 0, Finance::Transaction.where(bank_account_id: Finance::BankAccount.where(user_id: workspace_ids)).where.not(user_id: workspace_ids).count
  end

  test "the evaluator scores the real engines against ground truth and reports gaps" do
    ws = workspace("small_business", months: 6)
    DemoStudio::Generator.new(ws).call
    result = DemoStudio::Evaluator.new(ws).call
    assert_equal Finance::CashFlowForecast::ENGINES, result["cash_flow"].map { |engine| engine["engine"] }
    runs = result["cash_flow"].flat_map { |engine| Array(engine["runs"]) }
    assert_equal [30, 60, 90], runs.map { |run| run["days"] }.uniq.sort
    assert runs.all? { |run| run["actual_change"].present? }
    assert_equal "ok", result.dig("receivables", "status")
    assert result.dig("receivables", "open_invoices").positive?
    assert_equal "not_implemented", result.dig("anomalies", "status")
    assert result["recommendations"]["insight_id"]
    assert_includes result["gaps"].map { |gap| gap["capability"] }, "anomaly_detection"
    assert ws.reload.evaluated_at
  end

  test "reset and delete remove only the workspace's synthetic user" do
    ws = workspace("overextended")
    DemoStudio::Generator.new(ws).call
    synthetic = ws.workspace_user
    person_before = DemoStudio::Isolation.fingerprint(@person)
    DemoStudio::Workspaces.delete!(ws)
    assert_nil User.find_by(id: synthetic.id)
    assert_equal 0, Finance::Transaction.where(user_id: synthetic.id).count
    assert_equal person_before, DemoStudio::Isolation.fingerprint(@person)
    assert User.exists?(@admin.id)
  end

  test "destroy_user! refuses a real account" do
    assert_raises(ArgumentError) { DemoStudio::Workspaces.destroy_user!(@person) }
    assert User.exists?(@person.id)
  end
end
