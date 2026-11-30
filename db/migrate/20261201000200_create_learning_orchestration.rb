class CreateLearningOrchestration < ActiveRecord::Migration[8.0]
  def change
    create_table :finance_learning_scopes do |t|
      t.string :scope_key, null: false
      t.references :learning_queue, index: {unique: true}, foreign_key: {to_table: :finance_learning_queues, on_delete: :cascade}
      t.datetime :last_successful_local_learning_at
      t.datetime :last_successful_cloud_learning_at
      t.datetime :last_successful_learning_at
      t.datetime :next_cloud_learning_due_at, default: -> { "CURRENT_TIMESTAMP + interval '168 hours'" }, null: false
      t.integer :learning_interval_seconds, default: 604800, null: false
      t.uuid :active_learning_run_id
      t.string :active_learning_source
      t.datetime :learning_lease_expires_at
      t.datetime :retry_at
      t.bigint :knowledge_version, default: 0, null: false
      t.bigint :last_processed_evidence_cursor, default: 0, null: false
      t.bigint :evidence_cursor, default: 0, null: false
      t.boolean :cloud_fallback_enabled, default: true, null: false
      t.string :catalog_digest
      t.jsonb :published_rules, default: [], null: false
      t.datetime :published_until
      t.timestamps
      t.index :scope_key, unique: true
      t.index [:next_cloud_learning_due_at, :id], where: "cloud_fallback_enabled AND evidence_cursor > last_processed_evidence_cursor", name: "finance_learning_due"
      t.check_constraint "(scope_key = 'global' AND learning_queue_id IS NULL) OR (scope_key LIKE 'tenant/%' AND learning_queue_id IS NOT NULL)", name: "finance_learning_scope_owner"
      t.check_constraint "learning_interval_seconds BETWEEN 3600 AND 7776000 AND last_processed_evidence_cursor BETWEEN 0 AND evidence_cursor", name: "finance_learning_cursor_limits"
      t.check_constraint "(active_learning_run_id IS NULL AND active_learning_source IS NULL AND learning_lease_expires_at IS NULL) OR (active_learning_run_id IS NOT NULL AND active_learning_source IS NOT NULL AND active_learning_source IN ('local','cloud') AND learning_lease_expires_at IS NOT NULL)", name: "finance_learning_lease_shape"
    end
    create_table :finance_learning_runs, id: :uuid, default: nil do |t|
      t.references :learning_scope, null: false, foreign_key: {to_table: :finance_learning_scopes, on_delete: :cascade}
      t.bigint :actor_id
      t.uuid :request_id, null: false
      t.string :source, null: false
      t.string :status, null: false
      t.datetime :started_at, null: false
      t.datetime :heartbeat_at, null: false
      t.datetime :completed_at
      t.bigint :from_cursor, null: false
      t.bigint :to_cursor, null: false
      t.bigint :knowledge_version
      t.string :proposal_digest, limit: 64
      t.bigint :usage_event_id
      t.bigint :cost_micros, default: 0
      t.jsonb :candidates, default: [], null: false
      t.jsonb :statistics, default: {}, null: false
      t.jsonb :published_rules, default: [], null: false
      t.string :catalog_digest
      t.index [:learning_scope_id, :request_id], unique: true
      t.index [:learning_scope_id, :started_at]
      t.check_constraint "((source = 'local' AND actor_id IS NOT NULL) OR (source = 'cloud' AND actor_id IS NULL)) AND status IN ('running','succeeded','partial','expired','cancelled','failed','rolled_back') AND from_cursor <= to_cursor", name: "finance_learning_run_shape"
    end
    create_table :finance_learning_events do |t|
      t.references :learning_scope, null: false, foreign_key: {to_table: :finance_learning_scopes, on_delete: :cascade}
      t.bigint :cursor, null: false
      t.string :kind, null: false
      t.integer :quantity, default: 1, null: false
      t.datetime :created_at, null: false
      t.index [:learning_scope_id, :cursor], unique: true
      t.check_constraint "cursor > 0 AND quantity > 0", name: "finance_learning_evidence_bounds"
    end
    reversible do |dir|
      dir.up do
        # Seed outstanding evidence from the previous queue exactly once, without altering source records.
        execute <<~SQL
          INSERT INTO finance_learning_queues (user_id, due_at)
          SELECT DISTINCT r.user_id, CURRENT_TIMESTAMP FROM finance_knowledge_revisions r
          WHERE NOT EXISTS (SELECT 1 FROM finance_learning_queues q WHERE q.user_id = r.user_id)
          ON CONFLICT (user_id) DO NOTHING
        SQL
        execute <<~SQL
          INSERT INTO finance_learning_scopes (scope_key, learning_queue_id, knowledge_version, evidence_cursor, created_at, updated_at)
          SELECT 'tenant/' || q.user_id, q.id, u.finance_knowledge_version, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
          FROM finance_learning_queues q JOIN users u ON u.id = q.user_id
          WHERE u.finance_knowledge_version > 0
        SQL
        execute <<~SQL
          INSERT INTO finance_learning_events (learning_scope_id, cursor, kind, quantity, created_at)
          SELECT id, 1, 'historical_review', 1, CURRENT_TIMESTAMP FROM finance_learning_scopes WHERE evidence_cursor = 1
        SQL
      end
    end
  end
end
