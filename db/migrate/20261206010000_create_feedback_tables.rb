# Universal Feedback System storage (docs/research/feedback-learning-credit-economy/03_FEEDBACK_AND_ACTIVE_LEARNING.md;
# models Feedback::Report, ReportEvent, LearningSignal, Tombstone). Additive only.
#
# Reports and their events/signals are owner data: they cascade with the user at the database level, but account
# deletion normally runs through Rails (User has_many :feedback_reports, dependent: :destroy) so attachments are
# purged and tombstones written. Tombstones are content-free and deliberately have no foreign keys: they must
# outlive the report and signal they record.
class CreateFeedbackTables < ActiveRecord::Migration[8.1]
  def change
    create_table :feedback_reports do |t|
      t.bigint :user_id, null: false
      t.string :surface, limit: 16, null: false
      t.string :subject_type, limit: 32, null: false
      t.string :subject_ref, limit: 64, null: false
      t.string :kind, limit: 16, null: false, default: "issue"
      t.string :rating, limit: 16
      t.string :failure_type, limit: 32
      t.string :status, limit: 16, null: false, default: "submitted"
      t.text :description
      t.text :expected_behavior
      t.jsonb :corrections, null: false, default: {}
      t.jsonb :answers, null: false, default: {}
      t.string :client, limit: 16
      t.string :fingerprint, limit: 64
      t.boolean :diagnostics_consent, null: false, default: false
      t.string :diagnostics_digest, limit: 64
      t.jsonb :diagnostics
      t.boolean :global_improvement_consent, null: false, default: false
      t.string :consent_version, limit: 32
      t.datetime :consented_at
      t.string :root_cause, limit: 32
      t.string :severity, limit: 8
      t.string :cluster_key, limit: 120
      t.boolean :reproducible
      t.integer :quality_score
      t.jsonb :quality_flags, null: false, default: []
      t.string :correction_scope, limit: 16
      t.string :global_outcome, limit: 32
      t.boolean :reward_eligible, null: false, default: false
      t.string :reward_status, limit: 16, null: false, default: "none"
      t.string :reward_grant_id, limit: 80
      t.jsonb :reward_quote
      t.string :reward_claim_ref, limit: 80
      t.datetime :attachments_expire_at
      t.bigint :reviewed_by_id
      t.datetime :reviewed_at
      t.datetime :withdrawn_at
      t.timestamps
    end
    add_foreign_key :feedback_reports, :users, on_delete: :cascade
    add_foreign_key :feedback_reports, :users, column: :reviewed_by_id, on_delete: :nullify
    add_index :feedback_reports, [:user_id, :created_at]
    add_index :feedback_reports, [:status, :created_at]
    add_index :feedback_reports, :cluster_key, where: "cluster_key IS NOT NULL"
    add_index :feedback_reports, :attachments_expire_at, where: "attachments_expire_at IS NOT NULL"
    add_index :feedback_reports, [:user_id, :fingerprint], unique: true, where: "withdrawn_at IS NULL AND fingerprint IS NOT NULL",
      name: "index_feedback_reports_open_fingerprint"
    add_check_constraint :feedback_reports, "status IN ('submitted','triaged','validated','rejected','resolved','withdrawn')", name: "feedback_reports_status"

    create_table :feedback_report_events do |t|
      t.bigint :report_id, null: false
      t.string :from_status, limit: 16
      t.string :to_status, limit: 16, null: false
      t.string :actor, limit: 16, null: false
      t.bigint :actor_id
      t.string :reason, limit: 200
      t.datetime :created_at, null: false
    end
    add_foreign_key :feedback_report_events, :feedback_reports, column: :report_id, on_delete: :cascade
    add_index :feedback_report_events, [:report_id, :created_at]

    create_table :feedback_learning_signals do |t|
      t.bigint :report_id, null: false
      t.bigint :user_id, null: false
      t.string :schema_version, limit: 32, null: false
      t.string :kind, limit: 32, null: false
      t.string :scope, limit: 16, null: false
      t.jsonb :payload, null: false, default: {}
      t.datetime :consumed_at
      t.string :consumer, limit: 40
      t.datetime :created_at, null: false
    end
    add_foreign_key :feedback_learning_signals, :feedback_reports, column: :report_id, on_delete: :cascade
    add_foreign_key :feedback_learning_signals, :users, on_delete: :cascade
    add_index :feedback_learning_signals, [:created_at, :id], where: "consumed_at IS NULL", name: "index_feedback_learning_signals_pending"
    add_index :feedback_learning_signals, :report_id

    create_table :feedback_tombstones do |t|
      t.bigint :report_id, null: false
      t.bigint :signal_id
      t.string :reason, limit: 16, null: false
      t.datetime :created_at, null: false
    end
    add_index :feedback_tombstones, :report_id
  end
end
