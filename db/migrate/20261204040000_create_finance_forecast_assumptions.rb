# Cash Flow Forecast 2.0, Data Loop B (owner spec; see 3a421bc2's message and
# app/services/finance/forecast_reconciliation.rb for why this was deferred from P0): one row per
# individually-expected future event that fed a forecast snapshot — a recurring rule's upcoming
# occurrence, or a probability-weighted expected receivable collection from
# Finance::Receivables::ExpectedCollectionsProvider (contract in DEMO_MASTER.md, built in 3754ade3).
# A person can confirm ("yes, this will happen as predicted") or dispute it (with a reason) before or
# after it matures; Finance::ForecastReconciliation uses confirmed/disputed/matched assumptions to
# attribute the event-level error causes (payment_delay, incorrect_recurring_pattern,
# one_time_transaction_distortion, seasonal_variation, currency_movement) that the aggregate-only P0
# reconciler could not justify on its own.
#
# Purely additive; nothing existing changes. No foreign key into any Receivables table: this is a
# read-only consumer of ExpectedCollectionsProvider's output (source_kind/source_id are informational
# only, per the agreed seam — Receivables Intelligence 2.0 owns its own tables).
class CreateFinanceForecastAssumptions < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_forecast_assumptions do |t|
      t.bigint :user_id, null: false
      t.bigint :forecast_snapshot_id, null: false
      t.string :kind, limit: 24, null: false
      t.string :source_kind, limit: 24
      t.bigint :source_id
      t.date :expected_on, null: false
      t.decimal :expected_amount, precision: 15, scale: 2, null: false
      t.string :currency, limit: 3, null: false
      t.string :confidence, limit: 20
      t.string :status, limit: 20, null: false, default: "unconfirmed"
      t.string :dispute_reason, limit: 30
      t.datetime :confirmed_at
      t.datetime :disputed_at
      t.datetime :withdrawn_at
      t.bigint :matched_transaction_id
      t.timestamps
    end
    add_foreign_key :finance_forecast_assumptions, :users, on_delete: :cascade
    add_foreign_key :finance_forecast_assumptions, :finance_forecast_snapshots, column: [:forecast_snapshot_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_forecast_assumptions_snapshot_owner"
    add_foreign_key :finance_forecast_assumptions, :finance_transactions, column: [:matched_transaction_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :nullify, name: "fk_finance_forecast_assumptions_matched_transaction_owner"
    add_index :finance_forecast_assumptions, [:user_id, :forecast_snapshot_id], name: "index_finance_forecast_assumptions_owner_snapshot"
    add_index :finance_forecast_assumptions, [:user_id, :status], name: "index_finance_forecast_assumptions_owner_status"
    add_index :finance_forecast_assumptions, [:forecast_snapshot_id, :kind, :source_kind, :source_id, :expected_on],
      unique: true, name: "index_finance_forecast_assumptions_dedup"
    add_check_constraint :finance_forecast_assumptions, "kind IN ('recurring_occurrence', 'expected_collection')",
      name: "finance_forecast_assumptions_kind"
    add_check_constraint :finance_forecast_assumptions, "status IN ('unconfirmed', 'confirmed', 'disputed', 'matched')",
      name: "finance_forecast_assumptions_status"
    add_check_constraint :finance_forecast_assumptions,
      "dispute_reason IS NULL OR dispute_reason IN ('wont_happen', 'different_amount', 'different_date', 'already_happened', 'other')",
      name: "finance_forecast_assumptions_dispute_reason"
    add_check_constraint :finance_forecast_assumptions, "currency ~ '^[A-Z]{3}$'", name: "finance_forecast_assumptions_currency"
    add_check_constraint :finance_forecast_assumptions,
      "confidence IS NULL OR confidence IN ('known', 'estimated', 'variable', 'low', 'medium', 'high', 'insufficient_data')",
      name: "finance_forecast_assumptions_confidence"
  end
end
