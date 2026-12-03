require "test_helper"

# Reports 2.0 persistence: saved definitions, immutable snapshots, export history (owner-scoped).
class FinanceReportDefinitionTest < ActiveSupport::TestCase
  DEFINITION = {"schema" => "billie-report/1", "title" => "Monthly", "period" => {"preset" => "last_12_months"}, "comparison" => "none",
                "currency" => "base", "filters" => [], "blocks" => []}.freeze

  setup do
    @user = create(:user)
    @other = create(:user)
  end

  def definition_for(user, **attrs)
    Finance::ReportDefinition.create!({user: user, title: "Monthly", schema_version: "billie-report/1", definition: DEFINITION}.merge(attrs))
  end

  def snapshot_for(user, definition = nil)
    Finance::ReportSnapshot.create!(user: user, report_definition: definition, title: "Monthly", period_start: Date.new(2026, 1, 1), period_end: Date.new(2026, 11, 30),
      currency: "USD", calculation_version: "reports-calc/1.0.0", facts_digest: "a" * 64, definition: DEFINITION, result: {"blocks" => {}}, generated_at: Time.current)
  end

  test "a definition gets a uuid, defaults to a saved manual report and is scoped to its owner" do
    record = definition_for(@user)
    assert_match(/\A\h{8}-/, record.uuid)
    assert_equal %w[report saved manual], [record.kind, record.status, record.origin]
    assert_equal [record], Finance::ReportDefinition.for_user(@user).live.to_a
    assert_empty Finance::ReportDefinition.for_user(@other)
  end

  test "rejects unknown kinds, origins, schema versions and non-definition payloads" do
    assert_raises(ActiveRecord::RecordInvalid) { definition_for(@user, kind: "dashboard") }
    assert_raises(ActiveRecord::RecordInvalid) { definition_for(@user, origin: "llm") }
    assert_raises(ActiveRecord::RecordInvalid) { definition_for(@user, schema_version: "billie-report/0") }
    assert_raises(ActiveRecord::RecordInvalid) { definition_for(@user, definition: {"schema" => "other"}) }
    assert_raises(ActiveRecord::RecordInvalid) { definition_for(@user, definition: DEFINITION.merge("blocks" => [{"type" => "text", "text" => "x" * 300_000}])) }
  end

  test "the database refuses invalid kinds even when model validation is skipped" do
    record = definition_for(@user)
    assert_raises(ActiveRecord::StatementInvalid) { Finance::ReportDefinition.transaction(requires_new: true) { record.update_column(:kind, "dashboard") } }
  end

  test "a stale writer fails instead of overwriting a newer edit" do
    record = definition_for(@user)
    stale = Finance::ReportDefinition.find(record.id)
    record.update!(title: "Newer")
    assert_raises(ActiveRecord::StaleObjectError) { stale.update!(title: "Older") }
    assert_equal "Newer", record.reload.title
  end

  test "soft delete keeps the row as a tombstone" do
    record = definition_for(@user)
    record.soft_delete!
    assert record.reload.deleted?
    assert_empty Finance::ReportDefinition.for_user(@user).live
  end

  test "snapshots are immutable once saved and cannot point at another owner's definition" do
    snapshot = snapshot_for(@user, definition_for(@user))
    assert snapshot.readonly?
    assert_raises(ActiveRecord::ReadOnlyRecord) { snapshot.update!(title: "Changed") }
    assert_raises(ActiveRecord::RecordInvalid) { snapshot_for(@user, definition_for(@other)) }
  end

  test "the database refuses a snapshot linked to another owner's definition" do
    foreign = definition_for(@other)
    snapshot = snapshot_for(@user)
    assert_raises(ActiveRecord::InvalidForeignKey) do
      Finance::ReportSnapshot.transaction(requires_new: true) { Finance::ReportSnapshot.where(id: snapshot.id).update_all(report_definition_id: foreign.id) }
    end
  end

  test "hard-deleting a definition that still has snapshots is refused, deleting the user cascades" do
    definition = definition_for(@user)
    snapshot_for(@user, definition)
    assert_raises(ActiveRecord::InvalidForeignKey, ActiveRecord::StatementInvalid) { Finance::ReportDefinition.transaction(requires_new: true) { Finance::ReportDefinition.where(id: definition.id).delete_all } }
    @user.destroy!
    assert_equal 0, Finance::ReportSnapshot.where(user_id: @user.id).count
    assert_equal 0, Finance::ReportDefinition.where(user_id: @user.id).count
  end

  test "exports record metadata only, validate the format and are immutable" do
    snapshot = snapshot_for(@user)
    export = Finance::ReportExport.create!(user: @user, report_snapshot: snapshot, title: "Monthly", format: "pdf", filename: "monthly.pdf",
      byte_size: 1024, sha256: "b" * 64, status: "completed", platform: "macos")
    assert export.readonly?
    assert_raises(ActiveRecord::RecordInvalid) { Finance::ReportExport.create!(user: @user, title: "x", format: "exe", filename: "x", status: "completed") }
    assert_raises(ActiveRecord::RecordInvalid) { Finance::ReportExport.create!(user: @other, report_snapshot: snapshot, title: "x", format: "csv", filename: "x.csv", status: "completed") }
  end
end
