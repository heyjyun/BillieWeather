# Storage of the financial materialization engine (Finance::Materialization,
# docs/campaigns/task-01/ARCHITECTURE.md). Additive: six new tables that earlier releases ignore.
# Nothing here is authoritative. Every row can be deleted and is rebuilt from the ledger.
#
# * finance_change_log: append-only queue of "this owner's money rows changed", written by database
#   triggers (Finance::Materialization::DatabaseObjects installs them; this migration does not) and consumed
#   by the refresher. Writers only INSERT here, so they never wait for each other or for a refresher.
#   No foreign key on purpose: a trigger insert must never fail a ledger write.
# * finance_materialization_states: one row per owner whose facts have been built.
# * finance_materialization_epochs: a new row invalidates every owner's facts (trigger reinstall, TRUNCATE).
# * finance_account_period_facts: posted sums per account, denomination and month (balances).
# * finance_flow_period_facts: basis sums per account, month, denomination, kind and category (totals).
# * finance_materialization_events: diagnostics of rebuilds, verification mismatches and repairs.
#
# Derived tables impose no format of their own (currency has no length limit: finance_statements.currency has
# none either), so a refresh cannot fail on a value the ledger accepted.
#
# Amount columns are numeric(38,4): sums of finance_transactions.amount numeric(15,2) and
# settled_amount numeric(28,4), exact, in the row's own denomination. Nothing is converted or rounded here.
class CreateFinanceMaterialization < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_change_log do |t|
      t.bigint :user_id, null: false
      t.string :domain, limit: 24, null: false
      t.string :effect, limit: 8, null: false
      t.bigint :account_key
      t.date :period
      t.datetime :created_at, null: false, default: -> { "CURRENT_TIMESTAMP" }
      t.index [:user_id, :id], name: "index_finance_change_log_on_owner"
      t.check_constraint "effect IN ('touch', 'keys', 'all')", name: "finance_change_log_effect"
      t.check_constraint "effect <> 'keys' OR (account_key IS NOT NULL AND period IS NOT NULL)", name: "finance_change_log_keys"
    end

    create_table :finance_materialization_epochs do |t|
      t.string :reason, limit: 120, null: false
      t.datetime :created_at, null: false, default: -> { "CURRENT_TIMESTAMP" }
    end

    create_table :finance_materialization_states do |t|
      t.bigint :user_id, null: false
      t.bigint :epoch, null: false
      t.string :engine_version, limit: 64, null: false
      t.bigint :revision, null: false, default: 0
      t.jsonb :revisions, null: false, default: {}
      t.datetime :built_at, null: false
      t.datetime :refreshed_at, null: false
      t.integer :build_count, null: false, default: 0
      t.integer :refresh_count, null: false, default: 0
      t.integer :repair_count, null: false, default: 0
      t.datetime :verified_at
      t.string :verified_status, limit: 16
      t.datetime :repaired_at
      t.timestamps
      t.index :user_id, unique: true, name: "index_finance_materialization_states_on_owner"
      t.foreign_key :users, on_delete: :cascade
    end

    create_table :finance_account_period_facts do |t|
      t.bigint :user_id, null: false
      t.bigint :bank_account_id, null: false
      t.string :currency, null: false, default: ""
      t.date :period, null: false
      t.integer :entries, null: false
      t.decimal :posted_sum, precision: 38, scale: 4, null: false
      t.integer :confirmed_rows, null: false
      t.date :last_on, null: false
      t.date :last_adjustment_on
      t.string :statement_currencies, array: true, null: false, default: []
      t.index [:user_id, :bank_account_id, :currency, :period], unique: true, name: "index_finance_account_period_facts_key"
      t.foreign_key :users, on_delete: :cascade
      t.check_constraint "entries > 0", name: "finance_account_period_facts_entries"
    end

    create_table :finance_flow_period_facts do |t|
      t.bigint :user_id, null: false
      t.bigint :account_key, null: false
      t.date :period, null: false
      t.string :currency, null: false, default: ""
      t.string :kind, null: false
      t.string :category, null: false
      t.boolean :excluded, null: false
      t.boolean :cancelled, null: false
      t.integer :entries, null: false
      t.decimal :basis_sum, precision: 38, scale: 4, null: false
      t.integer :exact_entries, null: false
      t.decimal :exact_basis_sum, precision: 38, scale: 4, null: false
      t.integer :tax_review_entries, null: false
      t.date :first_on, null: false
      t.date :last_on, null: false
      t.bigint :first_id, null: false
      t.bigint :exact_first_id
      t.index [:user_id, :account_key, :period, :currency, :kind, :category, :excluded, :cancelled], unique: true, name: "index_finance_flow_period_facts_key"
      t.index [:user_id, :period], name: "index_finance_flow_period_facts_on_owner_period"
      t.foreign_key :users, on_delete: :cascade
      t.check_constraint "entries > 0", name: "finance_flow_period_facts_entries"
    end

    create_table :finance_materialization_events do |t|
      t.bigint :user_id
      t.string :kind, limit: 32, null: false
      t.string :reader, limit: 48
      t.jsonb :details, null: false, default: {}
      t.datetime :created_at, null: false, default: -> { "CURRENT_TIMESTAMP" }
      t.index [:user_id, :created_at], name: "index_finance_materialization_events_on_owner"
      t.index [:kind, :created_at], name: "index_finance_materialization_events_on_kind"
      t.foreign_key :users, on_delete: :cascade
    end
  end
end
