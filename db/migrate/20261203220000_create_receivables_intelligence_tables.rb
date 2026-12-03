# Receivables Intelligence 2.0 (docs/architecture/receivables-risk.md successor): the closed-loop
# prediction -> feedback -> collection action -> payment outcome -> evaluation data the existing
# Receivables Risk feature never persisted. `Finance::Receivables::Analysis` today recomputes the
# heuristic fresh on every call; nothing records what was predicted on a given day, so there is
# nothing to evaluate later. These four tables are purely additive (nothing existing changes).
#
# Not reused, and why:
# - Finance::KnowledgeRevision (candidate/shadow/active merchant and spending-pattern rules) is a
#   different shape (one row per match_key version) and has no notion of an invoice or a dated
#   30/60/90-day forecast; a prediction snapshot is immutable evidence for evaluation, not a
#   candidate rule awaiting promotion.
# - Finance::InsightEvent is insight-scoped, not invoice-scoped, and its KINDS vocabulary
#   (displayed/opened/...) does not cover payment promises, matches or write-offs. Collection events
#   below follow the same append-only shape for the same reason InsightEvent itself was justified
#   over LearningEvent: a timestamped, entity-scoped lifecycle timeline, not a counter stream.
# - Prediction review (looks_right/too_high/too_low) and payment-match review (suggested/confirmed/
#   rejected) are NOT folded into the generic collection_events log: they need their own typed,
#   queryable columns (verdict, reasons, score, evidence) for calibration and matching-rule tuning,
#   so each gets its own table instead of a jsonb payload.
class CreateReceivablesIntelligenceTables < ActiveRecord::Migration[8.1]
  MONEY_LIMIT = "10000000000000"

  def change
    # Immutable: one row per prediction actually shown, never overwritten by a later prediction.
    # `readonly?` on the model enforces this in-process; nothing here ever runs UPDATE.
    create_table :finance_receivable_prediction_snapshots do |t|
      t.bigint :user_id, null: false
      t.bigint :invoice_id, null: false
      t.bigint :customer_id, null: false
      t.datetime :generated_at, null: false
      t.date :generated_on, null: false # generated_at's date, for the one-per-invoice-per-day uniqueness below
      t.decimal :outstanding_amount, precision: 15, scale: 2, null: false
      t.string :currency, limit: 3, null: false
      t.date :due_on, null: false
      t.string :features_version, limit: 40, null: false
      t.jsonb :features, null: false, default: {}
      t.string :scorer_version, limit: 40, null: false
      t.decimal :probability_30, precision: 5, scale: 4
      t.decimal :probability_60, precision: 5, scale: 4
      t.decimal :probability_90, precision: 5, scale: 4
      t.date :expected_payment_on
      t.decimal :expected_collection_amount, precision: 15, scale: 2
      t.decimal :estimated_loss_amount, precision: 15, scale: 2
      t.string :risk_level, limit: 10, null: false
      t.string :risk_basis, limit: 20, null: false
      t.string :confidence, limit: 10, null: false
      t.boolean :calibrated, null: false, default: false
      t.jsonb :evidence, null: false, default: {}
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_receivable_prediction_snapshots, :users, on_delete: :cascade
    add_foreign_key :finance_receivable_prediction_snapshots, :finance_receivable_invoices, column: [:invoice_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_receivable_prediction_snapshots_invoice_owner"
    add_foreign_key :finance_receivable_prediction_snapshots, :finance_receivable_customers, column: [:customer_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_receivable_prediction_snapshots_customer_owner"
    add_index :finance_receivable_prediction_snapshots, [:id, :user_id], unique: true, name: "index_finance_receivable_prediction_snapshots_on_id_and_owner"
    add_index :finance_receivable_prediction_snapshots, [:user_id, :invoice_id, :generated_on], unique: true, name: "index_finance_receivable_snapshots_owner_invoice_day"
    add_index :finance_receivable_prediction_snapshots, [:user_id, :generated_at], name: "index_finance_receivable_snapshots_owner_generated"
    add_check_constraint :finance_receivable_prediction_snapshots, "outstanding_amount > 0 AND outstanding_amount < #{MONEY_LIMIT}",
      name: "finance_receivable_prediction_snapshots_amount"
    add_check_constraint :finance_receivable_prediction_snapshots, "currency ~ '^[A-Z]{3}$'", name: "finance_receivable_prediction_snapshots_currency"
    add_check_constraint :finance_receivable_prediction_snapshots, "risk_level IN ('low', 'medium', 'high')",
      name: "finance_receivable_prediction_snapshots_risk_level"
    add_check_constraint :finance_receivable_prediction_snapshots, "risk_basis IN ('model', 'aging_only')",
      name: "finance_receivable_prediction_snapshots_risk_basis"
    add_check_constraint :finance_receivable_prediction_snapshots, "confidence IN ('low', 'medium', 'high')",
      name: "finance_receivable_prediction_snapshots_confidence"
    %w[probability_30 probability_60 probability_90].each do |column|
      add_check_constraint :finance_receivable_prediction_snapshots, "#{column} IS NULL OR (#{column} >= 0 AND #{column} <= 1)",
        name: "finance_receivable_prediction_snapshots_#{column}_range"
    end

    # Immutable: a person's verdict on one specific snapshot. Never edited after submission — a
    # changed mind is a new row, so the review history stays auditable.
    create_table :finance_receivable_prediction_feedbacks do |t|
      t.bigint :user_id, null: false
      t.bigint :invoice_id, null: false
      t.bigint :prediction_snapshot_id, null: false
      t.string :verdict, limit: 20, null: false
      t.jsonb :reasons, null: false, default: []
      t.text :note
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_receivable_prediction_feedbacks, :users, on_delete: :cascade
    add_foreign_key :finance_receivable_prediction_feedbacks, :finance_receivable_invoices, column: [:invoice_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_receivable_prediction_feedbacks_invoice_owner"
    add_foreign_key :finance_receivable_prediction_feedbacks, :finance_receivable_prediction_snapshots, column: [:prediction_snapshot_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_receivable_prediction_feedbacks_snapshot_owner"
    add_index :finance_receivable_prediction_feedbacks, [:user_id, :invoice_id, :created_at], name: "index_finance_receivable_prediction_feedbacks_on_owner_invoice"
    add_index :finance_receivable_prediction_feedbacks, :prediction_snapshot_id, name: "index_finance_receivable_prediction_feedbacks_on_snapshot"
    add_check_constraint :finance_receivable_prediction_feedbacks, "verdict IN ('looks_right', 'too_high', 'too_low')",
      name: "finance_receivable_prediction_feedbacks_verdict"
    add_check_constraint :finance_receivable_prediction_feedbacks, "jsonb_typeof(reasons) = 'array'",
      name: "finance_receivable_prediction_feedbacks_reasons_shape"

    # Append-only lifecycle timeline: collection recommendations, collection actions, payment
    # promises, payment matches and outcome changes. Deliberately excludes prediction_generated/
    # reviewed/confirmed and risk_feedback_submitted, which the two tables above already capture
    # with typed columns (see header comment).
    create_table :finance_receivable_collection_events do |t|
      t.bigint :user_id, null: false
      t.bigint :invoice_id, null: false
      t.bigint :customer_id, null: false
      t.bigint :prediction_snapshot_id
      t.string :kind, limit: 40, null: false
      t.jsonb :metadata, null: false, default: {}
      t.datetime :occurred_at, null: false
      t.date :effective_on, null: false # the business date the event is about, not necessarily when it was recorded
      t.string :source, limit: 20, null: false, default: "user"
      t.string :idempotency_key, limit: 100
      t.integer :schema_version, null: false, default: 1
      t.timestamps
    end
    add_foreign_key :finance_receivable_collection_events, :users, on_delete: :cascade
    add_foreign_key :finance_receivable_collection_events, :finance_receivable_invoices, column: [:invoice_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_receivable_collection_events_invoice_owner"
    add_foreign_key :finance_receivable_collection_events, :finance_receivable_customers, column: [:customer_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_receivable_collection_events_customer_owner"
    add_foreign_key :finance_receivable_collection_events, :finance_receivable_prediction_snapshots, column: [:prediction_snapshot_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :nullify, name: "fk_finance_receivable_collection_events_snapshot_owner"
    add_index :finance_receivable_collection_events, [:user_id, :invoice_id, :occurred_at], name: "index_finance_receivable_collection_events_on_owner_invoice"
    add_index :finance_receivable_collection_events, [:invoice_id, :kind], name: "index_finance_receivable_collection_events_on_invoice_and_kind"
    add_index :finance_receivable_collection_events, [:user_id, :idempotency_key], unique: true, where: "idempotency_key IS NOT NULL",
      name: "index_finance_receivable_collection_events_on_owner_idempotency"
    add_check_constraint :finance_receivable_collection_events, "kind IN (" \
      "'recommendation_viewed', 'recommendation_accepted', 'recommendation_dismissed', " \
      "'recommendation_rated_helpful', 'recommendation_rated_not_helpful', 'collection_action_executed', " \
      "'payment_promise_recorded', 'payment_promise_fulfilled', 'payment_promise_missed', " \
      "'payment_match_suggested', 'payment_match_confirmed', 'payment_match_rejected', " \
      "'partial_payment_recorded', 'full_payment_recorded', 'invoice_disputed', 'invoice_written_off', " \
      "'payment_reversed', 'outcome_corrected', 'customer_information_corrected')", name: "finance_receivable_collection_events_kind"
    add_check_constraint :finance_receivable_collection_events, "source IN ('user', 'system', 'scheduled_job')",
      name: "finance_receivable_collection_events_source"

    # One row per (transaction, invoice) candidate pair. Confirming one creates/links a
    # Finance::ReceivablePayment (the existing reconciliation data model, extended not replaced);
    # rejecting one leaves the row as a negative example for future matching-rule tuning.
    create_table :finance_receivable_match_candidates do |t|
      t.bigint :user_id, null: false
      t.bigint :transaction_id, null: false
      t.bigint :invoice_id, null: false
      t.jsonb :evidence, null: false, default: {}
      t.decimal :score, precision: 5, scale: 4, null: false
      t.string :status, limit: 20, null: false, default: "suggested"
      t.bigint :decided_by_id
      t.datetime :decided_at
      t.bigint :resulting_payment_id
      t.timestamps
    end
    add_foreign_key :finance_receivable_match_candidates, :users, on_delete: :cascade
    add_foreign_key :finance_receivable_match_candidates, :finance_transactions, column: :transaction_id, on_delete: :cascade
    add_foreign_key :finance_receivable_match_candidates, :finance_receivable_invoices, column: [:invoice_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_receivable_match_candidates_invoice_owner"
    add_foreign_key :finance_receivable_match_candidates, :users, column: :decided_by_id, on_delete: :nullify
    add_foreign_key :finance_receivable_match_candidates, :finance_receivable_payments, column: :resulting_payment_id, on_delete: :nullify
    add_index :finance_receivable_match_candidates, [:transaction_id, :invoice_id], unique: true,
      name: "index_finance_receivable_match_candidates_tx_invoice"
    add_index :finance_receivable_match_candidates, [:user_id, :status], name: "index_finance_receivable_match_candidates_on_owner_status"
    add_index :finance_receivable_match_candidates, :invoice_id, name: "index_finance_receivable_match_candidates_on_invoice"
    add_check_constraint :finance_receivable_match_candidates, "status IN ('suggested', 'confirmed', 'rejected', 'reviewed_later', 'reversed')",
      name: "finance_receivable_match_candidates_status"
    add_check_constraint :finance_receivable_match_candidates, "score >= 0 AND score <= 1", name: "finance_receivable_match_candidates_score"
    add_check_constraint :finance_receivable_match_candidates, "(status = 'confirmed') = (resulting_payment_id IS NOT NULL) OR status = 'reversed'",
      name: "finance_receivable_match_candidates_confirmed_has_payment"
  end
end
