# Billie Command Engine (docs/architecture/billie-command.md): one row per natural-language command
# (operational metadata, no raw text unless the retention policy allows it) and one row per execution
# (the validated plan, its confirmation binding, idempotency key, result and undo state).
# Additive only: two new tables, no change to existing data.
class CreateBillieCommandTables < ActiveRecord::Migration[8.1]
  def change
    create_table :billie_command_requests, id: :uuid do |t|
      t.references :user, null: false, foreign_key: {on_delete: :cascade}, index: false
      t.uuid :request_id, null: false
      t.string :schema_version, limit: 8, null: false
      t.string :client, limit: 16, null: false
      t.string :locale, limit: 16
      t.string :current_page, limit: 40
      # Keyed digest of the normalized input: groups repeats without keeping the text.
      t.string :input_digest, limit: 64
      t.integer :input_length, null: false, default: 0
      # Encrypted, only when BILLIE_COMMAND_RAW_RETENTION_DAYS > 0, and erased at raw_expires_at.
      t.text :normalized_input
      t.datetime :raw_expires_at
      t.string :status, limit: 24, null: false
      t.string :command_type, limit: 16
      t.string :intent, limit: 48
      t.jsonb :intents, null: false, default: []
      t.string :route, limit: 24
      t.string :rule_id, limit: 80
      t.string :rule_version, limit: 16
      t.string :provider, limit: 40
      t.string :model, limit: 120
      t.string :prompt_version, limit: 16
      t.integer :input_tokens
      t.integer :output_tokens
      t.bigint :cost_micros
      t.string :cost_kind, limit: 12
      t.jsonb :usage_event_ids, null: false, default: []
      t.boolean :repair_attempted, null: false, default: false
      t.integer :parse_ms
      t.integer :execution_ms
      t.integer :total_ms
      t.string :validation_outcome, limit: 24
      t.string :confirmation_outcome, limit: 24
      t.string :execution_outcome, limit: 24
      t.string :error_code, limit: 48
      t.boolean :corrected, null: false, default: false
      t.boolean :undone, null: false, default: false
      t.timestamps
      t.index [:user_id, :request_id], unique: true
      t.index [:user_id, :created_at]
      t.index :created_at
      t.index :raw_expires_at, where: "raw_expires_at IS NOT NULL"
    end

    create_table :billie_command_executions, id: :uuid do |t|
      t.references :command_request, type: :uuid, null: false, foreign_key: {to_table: :billie_command_requests, on_delete: :cascade}
      t.references :user, null: false, foreign_key: {on_delete: :cascade}, index: false
      t.string :status, limit: 32, null: false
      t.string :risk, limit: 8, null: false
      t.jsonb :plan, null: false, default: {}
      t.string :plan_digest, limit: 64, null: false
      t.jsonb :preview, null: false, default: {}
      t.jsonb :record_versions, null: false, default: {}
      t.string :confirmation_digest, limit: 64
      t.datetime :expires_at, null: false
      t.string :idempotency_key, limit: 100, null: false
      t.jsonb :result
      t.jsonb :undo_payload
      t.string :undo_token_digest, limit: 64
      t.datetime :undo_expires_at
      t.datetime :undone_at
      t.datetime :committed_at
      t.timestamps
      t.index [:user_id, :idempotency_key], unique: true
      t.index [:user_id, :created_at]
      t.index :undo_token_digest, unique: true, where: "undo_token_digest IS NOT NULL"
    end
  end
end
