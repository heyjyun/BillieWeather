# Cash Flow Forecast 2.0 (owner spec, 2026-12-03): the forecast page has never persisted what it showed,
# so there has never been anything to compare a forecast against once the days it covered actually
# happened. These three tables are purely additive; nothing existing changes.
#
# Reuse decisions:
# - Mirrors Receivables Intelligence's snapshot/feedback split (db/migrate/20261203220000) rather than
#   inventing a new shape: an immutable snapshot of what was shown, plus a feedback row.
# - Feedback here is mutable (one row per snapshot per person, updated in place) rather than
#   append-only like Receivables' prediction feedback: the owner's spec explicitly asks for "change or
#   withdraw", not a new row per change, because lightweight forecast feedback is a single ongoing
#   opinion about one snapshot, not a sequence of distinct reviews.
# - Finance::KnowledgeRevision/LearningScope (docs/architecture/learning-cycle.md) is reused later for
#   promoting a *pattern* noticed across many outcomes (e.g. "this recurring payment is consistently
#   10 days late") into an active forecasting rule; it has no notion of a dated forecast snapshot or a
#   point-in-time balance projection, so it cannot hold the evidence itself. finance_forecast_outcomes
#   is that evidence; turning repeated evidence into a KnowledgeRevision is follow-up work (tracked in
#   docs/architecture/cash-flow-forecast-2.md), not done by this migration.
# - Finance::ForecastEvaluation (app/services/finance/forecast_evaluation.rb) is an unrelated, pre-existing
#   AI Insight helper that interprets a synthetic fixture dataset; it is not touched and does not back
#   these tables.
class CreateCashFlowForecastTables < ActiveRecord::Migration[8.1]
  MONEY_LIMIT = "10000000000000"

  def change
    # Immutable: one row per forecast actually shown, never overwritten by a later forecast. `readonly?`
    # on the model enforces this in-process. The unique index below is what keeps this table from
    # growing one row per page view: the same person, day and request shape (horizon, engine, scenario
    # adjustments) reuses its snapshot for the rest of that day.
    create_table :finance_forecast_snapshots do |t|
      t.bigint :user_id, null: false
      t.datetime :generated_at, null: false
      t.date :generated_on, null: false
      t.integer :days, null: false
      t.string :requested_engine, limit: 10, null: false
      t.string :method, limit: 10, null: false
      t.decimal :income_adjustment, precision: 8, scale: 2, null: false, default: 0
      t.decimal :expense_adjustment, precision: 8, scale: 2, null: false, default: 0
      t.bigint :excluded_income_ids, null: false, default: [], array: true
      t.string :currency, limit: 3, null: false
      t.bigint :fx_snapshot_id # informational provenance only (Fx::Store#id); not a hard reference
      t.decimal :starting_balance, precision: 15, scale: 2
      t.boolean :balance_available, null: false, default: false
      t.boolean :balance_complete, null: false, default: false
      t.boolean :has_history, null: false, default: false
      t.integer :history_days, null: false, default: 0
      t.decimal :daily_income, precision: 15, scale: 2, null: false, default: 0
      t.decimal :daily_expenses, precision: 15, scale: 2, null: false, default: 0
      t.decimal :projected_ending_balance, precision: 15, scale: 2
      t.jsonb :points, null: false, default: []
      t.jsonb :assumptions, null: false, default: []
      t.text :model_notice
      t.string :data_readiness, limit: 12, null: false
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_forecast_snapshots, :users, on_delete: :cascade
    add_index :finance_forecast_snapshots, [:id, :user_id], unique: true, name: "index_finance_forecast_snapshots_on_id_and_owner"
    add_index :finance_forecast_snapshots, [:user_id, :generated_on, :days, :requested_engine, :income_adjustment, :expense_adjustment],
      unique: true, name: "index_finance_forecast_snapshots_owner_shape_day"
    add_index :finance_forecast_snapshots, [:user_id, :generated_at], name: "index_finance_forecast_snapshots_owner_generated"
    add_check_constraint :finance_forecast_snapshots, "days BETWEEN 1 AND 90", name: "finance_forecast_snapshots_days"
    add_check_constraint :finance_forecast_snapshots, "requested_engine IN ('prophet', 'chronos', 'linear')",
      name: "finance_forecast_snapshots_requested_engine"
    add_check_constraint :finance_forecast_snapshots, "method IN ('prophet', 'chronos', 'linear')", name: "finance_forecast_snapshots_method"
    add_check_constraint :finance_forecast_snapshots, "currency ~ '^[A-Z]{3}$'", name: "finance_forecast_snapshots_currency"
    add_check_constraint :finance_forecast_snapshots, "data_readiness IN ('ready', 'partial', 'outdated', 'insufficient')",
      name: "finance_forecast_snapshots_data_readiness"
    add_check_constraint :finance_forecast_snapshots, "jsonb_typeof(points) = 'array' AND jsonb_typeof(assumptions) = 'array'",
      name: "finance_forecast_snapshots_shape"
    add_check_constraint :finance_forecast_snapshots,
      "starting_balance IS NULL OR (starting_balance > -#{MONEY_LIMIT} AND starting_balance < #{MONEY_LIMIT})",
      name: "finance_forecast_snapshots_starting_balance"

    # One row per (person, snapshot): "does this forecast match your expectations?" Mutable by design
    # (see header) — confirming, changing or withdrawing an opinion updates this row rather than adding
    # a new one. withdrawn_at is set, never deleted, so a withdrawn opinion still leaves an audit trail.
    create_table :finance_forecast_feedbacks do |t|
      t.bigint :user_id, null: false
      t.bigint :forecast_snapshot_id, null: false
      t.string :rating, limit: 20, null: false
      t.jsonb :reasons, null: false, default: []
      t.text :explanation
      t.datetime :withdrawn_at
      t.timestamps
    end
    add_foreign_key :finance_forecast_feedbacks, :users, on_delete: :cascade
    add_foreign_key :finance_forecast_feedbacks, :finance_forecast_snapshots, column: [:forecast_snapshot_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_forecast_feedbacks_snapshot_owner"
    add_index :finance_forecast_feedbacks, [:user_id, :forecast_snapshot_id], unique: true,
      name: "index_finance_forecast_feedbacks_owner_snapshot"
    add_check_constraint :finance_forecast_feedbacks, "rating IN ('looks_right', 'too_optimistic', 'too_conservative', 'missing_something')",
      name: "finance_forecast_feedbacks_rating"
    add_check_constraint :finance_forecast_feedbacks, "jsonb_typeof(reasons) = 'array'", name: "finance_forecast_feedbacks_reasons_shape"
    add_check_constraint :finance_forecast_feedbacks, "rating = 'looks_right' AND reasons = '[]' OR rating <> 'looks_right'",
      name: "finance_forecast_feedbacks_reasons_only_on_disagreement"

    # One row per snapshot, updated as more actual data arrives (incremental reconciliation) until it
    # reaches a terminal state. Never claims a shortfall or event "didn't happen" just because recent
    # transaction coverage is thin (see coverage_through) — that is insufficient_data, not a verified miss.
    create_table :finance_forecast_outcomes do |t|
      t.bigint :user_id, null: false
      t.bigint :forecast_snapshot_id, null: false
      t.string :state, limit: 20, null: false, default: "pending"
      t.datetime :evaluated_at, null: false
      t.date :coverage_through
      t.decimal :predicted_ending_balance, precision: 15, scale: 2
      t.decimal :actual_ending_balance, precision: 15, scale: 2
      t.decimal :balance_error, precision: 15, scale: 2
      t.decimal :predicted_net_cash_flow, precision: 15, scale: 2
      t.decimal :actual_net_cash_flow, precision: 15, scale: 2
      t.decimal :predicted_inflows, precision: 15, scale: 2
      t.decimal :actual_inflows, precision: 15, scale: 2
      t.decimal :predicted_outflows, precision: 15, scale: 2
      t.decimal :actual_outflows, precision: 15, scale: 2
      t.jsonb :error_causes, null: false, default: []
      t.jsonb :evidence, null: false, default: {}
      t.string :currency, limit: 3, null: false
      t.integer :horizon_days, null: false
      t.timestamps
    end
    add_foreign_key :finance_forecast_outcomes, :users, on_delete: :cascade
    add_foreign_key :finance_forecast_outcomes, :finance_forecast_snapshots, column: [:forecast_snapshot_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_forecast_outcomes_snapshot_owner"
    add_index :finance_forecast_outcomes, [:user_id, :forecast_snapshot_id], unique: true, name: "index_finance_forecast_outcomes_owner_snapshot"
    add_index :finance_forecast_outcomes, [:user_id, :state, :horizon_days], name: "index_finance_forecast_outcomes_owner_state_horizon"
    add_check_constraint :finance_forecast_outcomes, "state IN ('pending', 'partially_observed', 'verified', 'ambiguous', 'insufficient_data')",
      name: "finance_forecast_outcomes_state"
    add_check_constraint :finance_forecast_outcomes, "currency ~ '^[A-Z]{3}$'", name: "finance_forecast_outcomes_currency"
    add_check_constraint :finance_forecast_outcomes, "horizon_days BETWEEN 1 AND 90", name: "finance_forecast_outcomes_horizon_days"
    add_check_constraint :finance_forecast_outcomes, "jsonb_typeof(error_causes) = 'array'", name: "finance_forecast_outcomes_error_causes_shape"
    add_check_constraint :finance_forecast_outcomes, "error_causes <@ '" \
      "[\"missing_account_data\", \"unexpected_income\", \"unexpected_expense\", \"payment_delay\", " \
      "\"payment_amount_difference\", \"incorrect_recurring_pattern\", \"one_time_transaction_distortion\", " \
      "\"seasonal_variation\", \"currency_movement\", \"model_estimation_error\", \"unknown_cause\"]'::jsonb",
      name: "finance_forecast_outcomes_error_causes_taxonomy"
  end
end
