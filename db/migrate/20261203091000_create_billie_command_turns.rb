# Conversation memory for Billie Command (docs/architecture/nl-intelligence-engine.md §Conversation). Additive only.
# One row per understood request in a conversation: structured discourse state only (the kind of request, the
# answers given, the preview awaiting confirmation, an open clarification). Never the raw text. Rows expire.
class CreateBillieCommandTurns < ActiveRecord::Migration[8.1]
  def change
    create_table :billie_command_turns do |t|
      t.bigint :user_id, null: false
      t.uuid :conversation_id, null: false
      t.uuid :command_request_id
      t.integer :position, null: false
      t.string :kind, limit: 16, null: false
      t.jsonb :facts, null: false, default: {}
      t.datetime :expires_at, null: false
      t.timestamps
      t.index [:user_id, :conversation_id, :position], unique: true, name: "index_billie_command_turns_on_conversation"
      t.index :expires_at
      t.check_constraint "kind IN ('ANSWER','ACTION','HYBRID','CLARIFICATION','FOLLOW_UP','OTHER')", name: "billie_command_turns_kind"
      t.check_constraint "position >= 1", name: "billie_command_turns_position"
    end
    add_foreign_key :billie_command_turns, :users, on_delete: :cascade
    add_foreign_key :billie_command_turns, :billie_command_requests, column: :command_request_id, on_delete: :nullify
  end
end
