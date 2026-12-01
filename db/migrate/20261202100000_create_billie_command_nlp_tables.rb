# Billie Command Engine, Phases 6–8 (docs/architecture/billie-command.md §System 1, §Learning, §Evals).
# Additive only: new tables, no change to existing data.
#
#   billie_command_rules            versioned, declarative System 1 rules (data, never code) and their lifecycle
#   billie_command_rule_events      every lifecycle transition (evaluation, shadow, promotion, rollback, …)
#   billie_command_preferences      one person's aliases and defaults (tenant-scoped; confirmed vs suggested)
#   billie_command_samples          sanitized learning samples (no user link unless personal)
#   billie_command_eval_runs        evaluation runs over the versioned corpus (metrics by family/locale)
#   billie_command_shadow_results   side-effect-free comparisons of a candidate rule with the authoritative route
#   billie_command_retention_runs   monitoring record of each retention run
class CreateBillieCommandNlpTables < ActiveRecord::Migration[8.1]
  def change
    create_table :billie_command_rules do |t|
      t.string :rule_key, limit: 80, null: false
      t.integer :version, null: false
      t.string :intent, limit: 48, null: false
      t.string :locales, array: true, null: false, default: []
      t.string :status, limit: 16, null: false
      t.string :risk_class, limit: 8, null: false, default: "read"
      t.jsonb :definition, null: false, default: {}
      t.jsonb :provenance, null: false, default: {}
      t.jsonb :evaluation, null: false, default: {}
      t.jsonb :coverage, null: false, default: {}
      t.jsonb :conflicts, null: false, default: []
      t.string :definition_digest, limit: 64, null: false
      t.datetime :promoted_at
      t.datetime :disabled_at
      t.string :status_reason, limit: 200
      t.timestamps
      t.index [:rule_key, :version], unique: true
      t.index :status
      t.index [:intent, :status]
      t.index :definition_digest
    end

    create_table :billie_command_rule_events do |t|
      t.references :rule, null: false, foreign_key: {to_table: :billie_command_rules, on_delete: :cascade}
      t.string :action, limit: 24, null: false
      t.string :from_status, limit: 16
      t.string :to_status, limit: 16
      t.string :reason, limit: 200
      t.bigint :actor_id
      t.jsonb :data, null: false, default: {}
      t.datetime :created_at, null: false
      t.index [:rule_id, :created_at]
    end

    create_table :billie_command_preferences do |t|
      t.references :user, null: false, foreign_key: {on_delete: :cascade}, index: false
      t.string :kind, limit: 24, null: false
      t.string :key, limit: 80, null: false
      t.string :value, limit: 120, null: false
      t.string :status, limit: 12, null: false
      t.string :provenance, limit: 24, null: false
      t.integer :uses, null: false, default: 0
      t.datetime :last_used_at
      t.timestamps
      t.index [:user_id, :kind, :key], unique: true
    end

    create_table :billie_command_samples do |t|
      t.references :user, foreign_key: {on_delete: :cascade}, index: true
      t.string :scope, limit: 12, null: false
      t.string :source, limit: 24, null: false
      t.string :locale, limit: 16
      t.string :intent, limit: 48, null: false
      t.text :template, null: false
      t.string :template_digest, limit: 64, null: false
      t.jsonb :slots, null: false, default: []
      t.jsonb :label, null: false, default: {}
      t.boolean :negative, null: false, default: false
      t.datetime :expires_at
      t.timestamps
      t.index [:scope, :intent, :locale]
      t.index :template_digest
      t.index :expires_at, where: "expires_at IS NOT NULL"
    end

    create_table :billie_command_eval_runs do |t|
      t.string :corpus_version, limit: 32, null: false
      t.string :split, limit: 16, null: false
      t.string :subject, limit: 80, null: false
      t.string :status, limit: 12, null: false
      t.integer :cases, null: false, default: 0
      t.jsonb :metrics, null: false, default: {}
      t.jsonb :by_family, null: false, default: {}
      t.jsonb :by_locale, null: false, default: {}
      t.jsonb :failures, null: false, default: []
      t.boolean :gate_passed
      t.bigint :actor_id
      t.datetime :started_at, null: false
      t.datetime :finished_at
      t.timestamps
      t.index :created_at
    end

    create_table :billie_command_shadow_results do |t|
      t.references :rule, null: false, foreign_key: {to_table: :billie_command_rules, on_delete: :cascade}
      t.uuid :command_request_id
      t.string :authoritative_route, limit: 24, null: false
      t.string :outcome, limit: 16, null: false
      t.jsonb :differences, null: false, default: []
      t.datetime :created_at, null: false
      t.index [:rule_id, :created_at]
      t.foreign_key :billie_command_requests, column: :command_request_id, on_delete: :nullify
    end

    create_table :billie_command_retention_runs do |t|
      t.string :status, limit: 12, null: false
      t.jsonb :counts, null: false, default: {}
      t.integer :failures, null: false, default: 0
      t.string :error, limit: 300
      t.datetime :started_at, null: false
      t.datetime :finished_at
      t.timestamps
      t.index :started_at
    end
  end
end
