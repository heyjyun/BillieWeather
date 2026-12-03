# Budget spec §7 periods/recurrence, §8 compound scopes, §12 lifecycle dates, §7/§6.2 rollover, §13 period
# history, §18 notifications and opt-in automation. Additive and reversible (`change` only):
# - new nullable/defaulted columns on finance_budgets; existing rows keep their exact meaning (empty
#   period_config = the legacy `period` with the book's month start; empty scope_rules = the legacy
#   category/project scope; empty rollover_policy = no rollover; empty preferences = the defaults);
# - strictly additive: no index or constraint is removed or replaced. Widening the period check constraint
#   and narrowing the one-budget-per-scope unique index are a separate, reviewed follow-up
#   (docs/handoff/budget-engine/migrations/20261204010100_relax_budget_period_and_scope_constraints.rb);
# - finance_budget_periods: one immutable row per closed period (history, period overrides, rollover);
#   unique (budget_id, starts_on) makes closing and rollover idempotent;
# - finance_budget_notifications: one row per notified event; unique (user_id, dedupe_key) prevents
#   repeated notifications for the same underlying event.
class BudgetPeriodsScopesRolloverNotifications < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_budgets, :period_config, :jsonb, null: false, default: {}
    add_column :finance_budgets, :starts_on, :date
    add_column :finance_budgets, :ends_on, :date
    add_column :finance_budgets, :scope_rules, :jsonb, null: false, default: {}
    add_column :finance_budgets, :rollover_policy, :jsonb, null: false, default: {}
    add_column :finance_budgets, :notification_preferences, :jsonb, null: false, default: {}
    add_column :finance_budgets, :automation, :jsonb, null: false, default: {}
    add_column :finance_budgets, :source_template, :string, limit: 120
    add_index :finance_budgets, [:user_id, :status, :ends_on], name: "index_finance_budgets_on_owner_status_end"
    add_check_constraint :finance_budgets, "ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on", name: "finance_budgets_dates"

    create_table :finance_budget_periods do |t|
      t.bigint :budget_id, null: false
      t.bigint :user_id, null: false
      t.date :starts_on, null: false
      t.date :ends_on
      t.decimal :planned_amount, precision: 15, scale: 2, null: false
      t.decimal :carried_in, precision: 15, scale: 2, null: false, default: 0
      t.decimal :spent, precision: 15, scale: 2
      t.decimal :carry_out, precision: 15, scale: 2
      t.string :currency, limit: 3
      # Per-line plan and actuals at close (envelopes/categories), and per-period overrides of the plan.
      t.jsonb :lines, null: false, default: []
      t.jsonb :overrides, null: false, default: {}
      t.integer :unconverted_count, null: false, default: 0
      t.string :status, null: false, default: "open"
      t.datetime :closed_at
      t.timestamps
    end
    add_foreign_key :finance_budget_periods, :finance_budgets, column: :budget_id, on_delete: :cascade
    add_foreign_key :finance_budget_periods, :users, on_delete: :cascade
    add_index :finance_budget_periods, [:budget_id, :starts_on], unique: true
    add_index :finance_budget_periods, :user_id
    add_check_constraint :finance_budget_periods, "status::text = ANY (ARRAY['open', 'closed'])", name: "finance_budget_periods_status"
    add_check_constraint :finance_budget_periods, "ends_on IS NULL OR ends_on >= starts_on", name: "finance_budget_periods_dates"

    create_table :finance_budget_notifications do |t|
      t.bigint :user_id, null: false
      t.bigint :budget_id, null: false
      t.string :kind, null: false
      t.string :dedupe_key, null: false, limit: 200
      t.date :period_starts_on
      t.jsonb :payload, null: false, default: {}
      t.datetime :read_at
      t.datetime :dismissed_at
      t.timestamps
    end
    add_foreign_key :finance_budget_notifications, :finance_budgets, column: :budget_id, on_delete: :cascade
    add_foreign_key :finance_budget_notifications, :users, on_delete: :cascade
    add_index :finance_budget_notifications, [:user_id, :dedupe_key], unique: true
    add_index :finance_budget_notifications, [:budget_id, :created_at]
    add_check_constraint :finance_budget_notifications, "kind::text = ANY (ARRAY['approaching_limit', 'over_limit', 'forecast_over', 'deadline_upcoming', 'recurring_upcoming', 'savings_milestone', 'funding_shortfall', 'period_review'])", name: "finance_budget_notifications_kind"
  end
end
