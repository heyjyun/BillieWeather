# WS06 (NIGHTLY_REVIEW F4, owner decision O4): a closed budget period stays exactly as it was closed, and a
# later correction is a separate, versioned row instead of an edit (docs/architecture/budget-engine.md §10).
#
# - finance_budget_periods.basis: what the period was measured with when it closed (scope document, rollover
#   policy, currency), so a later re-measurement uses the same definition and never the budget's later edits.
#   NULL on rows closed before this migration: those are never restated automatically.
# - finance_budget_period_restatements: append-only. One row per detected difference between a closed period's
#   effective figures and what the ledger says now. `applied` says whether the figures count (restatement
#   policy) or are only on record (grace-period policy: closed history stays frozen).
#
# Additive: one nullable column and one new table. Nothing is backfilled or rewritten. Rollback drops both;
# closed periods then read their original figures again.
class AddBudgetPeriodRestatements < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_budget_periods, :basis, :jsonb

    create_table :finance_budget_period_restatements do |t|
      t.bigint :budget_period_id, null: false
      t.bigint :budget_id, null: false
      t.bigint :user_id, null: false
      t.integer :version, null: false
      t.string :reason, null: false, limit: 40
      t.string :policy, null: false, limit: 20
      t.boolean :applied, null: false, default: true
      t.decimal :previous_spent, precision: 15, scale: 2
      t.decimal :previous_carried_in, precision: 15, scale: 2, null: false
      t.decimal :previous_carry_out, precision: 15, scale: 2
      t.integer :previous_unconverted_count, null: false, default: 0
      t.decimal :spent, precision: 15, scale: 2, null: false
      t.decimal :carried_in, precision: 15, scale: 2, null: false
      t.decimal :carry_out, precision: 15, scale: 2, null: false
      t.integer :unconverted_count, null: false, default: 0
      # What set it off: ids of entries added or changed after the previous measurement, counts, the upstream
      # restatement whose carry changed this period's carried-in.
      t.jsonb :trigger, null: false, default: {}
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_budget_period_restatements, :finance_budget_periods, column: :budget_period_id, on_delete: :cascade
    add_foreign_key :finance_budget_period_restatements, :finance_budgets, column: :budget_id, on_delete: :cascade
    add_foreign_key :finance_budget_period_restatements, :users, on_delete: :cascade
    add_index :finance_budget_period_restatements, [:budget_period_id, :version], unique: true, name: "index_budget_period_restatements_on_period_version"
    add_index :finance_budget_period_restatements, :budget_id
    add_index :finance_budget_period_restatements, :user_id
    add_check_constraint :finance_budget_period_restatements, "version >= 1", name: "finance_budget_period_restatements_version"
    add_check_constraint :finance_budget_period_restatements,
      "reason::text = ANY (ARRAY['late_transactions', 'transaction_corrections', 'reclassification', 'carry_chain'])",
      name: "finance_budget_period_restatements_reason"
    add_check_constraint :finance_budget_period_restatements, "policy::text = ANY (ARRAY['restatement', 'grace_period'])",
      name: "finance_budget_period_restatements_policy"
  end
end
