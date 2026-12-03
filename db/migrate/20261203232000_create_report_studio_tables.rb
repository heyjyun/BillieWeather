# Reports 2.0 (docs/architecture/reports-2.md): saved report definitions and personal templates,
# immutable report snapshots, and export history. Purely additive: three new owner-scoped tables,
# nothing existing changes.
#
# - Definitions hold the versioned, backend-independent Report Definition JSON (schema billie-report/1;
#   packages/reporting/schema/report-definition.v1.schema.json). `lock_version` is the optimistic
#   concurrency token sync uses so a stale device never silently overwrites a newer edit, and
#   `deleted_at` is the tombstone sync needs to propagate a delete.
# - Snapshots are immutable evidence: the definition as run, the computed results, the period,
#   calculation version and exchange rates applied, and a digest of the facts they were computed from.
#   Nothing updates a snapshot; regenerating creates a new one.
# - Exports record what was downloaded (format, size, digest) — never the file itself, so a large
#   export is not stored twice. Re-export regenerates from the snapshot or the live definition.
#
# Not reused, and why: Finance::LocalDatabaseReport is device/database metadata, not report content;
# Finance::BudgetTemplate is budget-specific. Learning signals go to the existing BAIE learning tables,
# not here.
class CreateReportStudioTables < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_report_definitions do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false
      t.string :kind, limit: 16, null: false, default: "report"   # report | template
      t.string :status, limit: 16, null: false, default: "saved"  # draft | saved
      t.string :title, limit: 160, null: false
      t.string :schema_version, limit: 32, null: false
      t.string :template_key, limit: 64
      t.integer :template_version
      t.string :origin, limit: 16, null: false, default: "manual" # system | manual | ai | learned
      t.jsonb :definition, null: false
      t.integer :lock_version, null: false, default: 0
      t.datetime :last_opened_at
      t.datetime :deleted_at
      t.timestamps
    end
    add_foreign_key :finance_report_definitions, :users, on_delete: :cascade
    add_index :finance_report_definitions, [:id, :user_id], unique: true, name: "index_finance_report_definitions_on_id_and_owner"
    add_index :finance_report_definitions, [:user_id, :uuid], unique: true
    add_index :finance_report_definitions, [:user_id, :deleted_at, :updated_at], name: "index_finance_report_definitions_owner_live"
    add_check_constraint :finance_report_definitions, "kind IN ('report','template')", name: "finance_report_definitions_kind"
    add_check_constraint :finance_report_definitions, "status IN ('draft','saved')", name: "finance_report_definitions_status"
    add_check_constraint :finance_report_definitions, "origin IN ('system','manual','ai','learned')", name: "finance_report_definitions_origin"
    add_check_constraint :finance_report_definitions, "pg_column_size(definition) <= 262144", name: "finance_report_definitions_size"

    create_table :finance_report_snapshots do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false
      t.bigint :report_definition_id
      t.string :title, limit: 160, null: false
      t.date :period_start
      t.date :period_end, null: false
      t.string :currency, limit: 3, null: false
      t.string :calculation_version, limit: 40, null: false
      t.string :facts_digest, limit: 64, null: false
      t.jsonb :definition, null: false
      t.jsonb :result, null: false
      t.jsonb :exchange_rates, null: false, default: []
      t.datetime :generated_at, null: false
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_report_snapshots, :users, on_delete: :cascade
    # Definitions are soft-deleted (tombstones), so a snapshot keeps its link; a hard purge of a
    # definition that still has snapshots is refused (NO ACTION, checked at statement end so a user-delete cascade still succeeds) rather than silently orphaning or deleting history.
    add_foreign_key :finance_report_snapshots, :finance_report_definitions, column: [:report_definition_id, :user_id], primary_key: [:id, :user_id],
      name: "fk_finance_report_snapshots_definition_owner"
    add_index :finance_report_snapshots, [:id, :user_id], unique: true, name: "index_finance_report_snapshots_on_id_and_owner"
    add_index :finance_report_snapshots, [:user_id, :uuid], unique: true
    add_index :finance_report_snapshots, [:user_id, :generated_at]
    add_index :finance_report_snapshots, [:report_definition_id, :user_id], name: "index_finance_report_snapshots_definition_owner"
    add_check_constraint :finance_report_snapshots, "period_start IS NULL OR period_start <= period_end", name: "finance_report_snapshots_period"
    add_check_constraint :finance_report_snapshots, "pg_column_size(result) <= 4194304", name: "finance_report_snapshots_size"

    create_table :finance_report_exports do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false
      t.bigint :report_definition_id
      t.bigint :report_snapshot_id
      t.string :title, limit: 160, null: false
      t.string :format, limit: 8, null: false
      t.string :scope, limit: 8, null: false, default: "report" # report | block
      t.string :block_key, limit: 64
      t.string :filename, limit: 200, null: false
      t.bigint :byte_size
      t.string :sha256, limit: 64
      t.string :status, limit: 12, null: false # completed | failed
      t.string :error_code, limit: 40
      t.string :platform, limit: 16, null: false, default: "web"
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_report_exports, :users, on_delete: :cascade
    add_foreign_key :finance_report_exports, :finance_report_definitions, column: [:report_definition_id, :user_id], primary_key: [:id, :user_id],
      name: "fk_finance_report_exports_definition_owner"
    add_foreign_key :finance_report_exports, :finance_report_snapshots, column: [:report_snapshot_id, :user_id], primary_key: [:id, :user_id],
      name: "fk_finance_report_exports_snapshot_owner"
    add_index :finance_report_exports, [:user_id, :uuid], unique: true
    add_index :finance_report_exports, [:user_id, :created_at]
    add_index :finance_report_exports, [:report_definition_id, :user_id], name: "index_finance_report_exports_definition_owner"
    add_index :finance_report_exports, [:report_snapshot_id, :user_id], name: "index_finance_report_exports_snapshot_owner"
    add_check_constraint :finance_report_exports, "format IN ('pdf','xlsx','csv','png','svg','html','json','docx','pptx','zip')", name: "finance_report_exports_format"
    add_check_constraint :finance_report_exports, "scope IN ('report','block')", name: "finance_report_exports_scope"
    add_check_constraint :finance_report_exports, "status IN ('completed','failed')", name: "finance_report_exports_status"
    add_check_constraint :finance_report_exports, "platform IN ('web','macos','windows','ios','android')", name: "finance_report_exports_platform"
    add_check_constraint :finance_report_exports, "byte_size IS NULL OR byte_size >= 0", name: "finance_report_exports_byte_size"
  end
end
