# Drafted migration: budget methods, lifecycle, templates, allocations, goals, revisions

Status: drafted and verified in an isolated `git archive` sandbox (see `verification_notes.md`), not
applied to the real repository. See `README.md` in this directory for why, and for how to apply once
`db/schema.rb` is actually free.

Rename the timestamp before use — `20261203130000` was correct against `db/schema.rb`'s version as of
drafting (`2026_12_03_120000`); the file has moved forward many times since. Use a fresh timestamp
newer than whatever `db/schema.rb`'s version comment shows when this is actually applied.

```ruby
class BudgetMethodsLifecycleAndTemplates < ActiveRecord::Migration[8.1]
  # Additive only (docs/architecture/budget-engine.md §3/§6): no column is dropped or renamed from
  # finance_budgets, so every existing budget keeps working unchanged. Existing rows get
  # method: "simple", status: "active" via the new columns' defaults (a metadata-only Postgres
  # operation for NOT NULL + default, no table rewrite).
  def up
    change_table :finance_budgets, bulk: true do |t|
      t.string :name
      t.string :purpose
      t.string :method, default: "simple", null: false
      t.string :status, default: "active", null: false
      t.string :currency
      t.bigint :parent_budget_id
      t.string :view_preference
    end
    add_foreign_key :finance_budgets, :finance_budgets, column: :parent_budget_id, on_delete: :nullify
    add_index :finance_budgets, :parent_budget_id
    add_check_constraint :finance_budgets, "method::text = ANY (ARRAY['simple', 'category', 'envelope', 'percentage', 'zero_based', 'goal', 'revenue_expense', 'hybrid'])", name: "finance_budgets_method"
    add_check_constraint :finance_budgets, "status::text = ANY (ARRAY['draft', 'scheduled', 'active', 'paused', 'completed', 'archived'])", name: "finance_budgets_status"

    # Fixes the Postgres/SQLite inconsistency noted in §6: SQLite's migration 0007 has always enforced
    # one budget per (period, category, project_id); Postgres never did. Guarded rather than assumed
    # safe, because this runs against real data eventually: Development has 0 existing budgets as of
    # this migration's authoring (verified via `RAILS_ENV=development bin/rails runner`), but a
    # from-scratch load of this migration against Production data is a different story, and a failed
    # `add_index` here must not block every other additive change in this migration from landing.
    duplicate_scopes = Finance::Budget.group(:user_id, :period, :category, :project_id).count.count { |_, n| n > 1 }
    if duplicate_scopes.zero?
      add_index :finance_budgets, "user_id, period, COALESCE(category, ''), COALESCE(project_id, 0)", unique: true, name: "index_finance_budgets_on_scope"
    else
      say "Skipping the unique scope index: #{duplicate_scopes} (user_id, period, category, project_id) group(s) already have more than one budget. Reconcile them first (see docs/architecture/budget-engine.md §6), then add the index in a follow-up migration.", true
    end

    create_table :finance_budget_templates do |t|
      # Every row here is a user-created/saved personal template (section 4's "create, save, reuse,
      # edit, delete their own templates"). The 37 system templates stay code-defined in
      # packages/finance-core/src/budget/templates.ts (§5) — not mirrored into this table, so there is
      # exactly one source of truth for them.
      t.bigint :user_id, null: false
      t.string :category, null: false
      t.string :name, null: false
      t.string :description
      t.jsonb :keywords, default: [], null: false
      t.string :recommended_method, null: false
      t.string :recommended_period, null: false
      t.jsonb :recommended_scope, default: {}, null: false
      t.string :icon
      t.timestamps
    end
    add_foreign_key :finance_budget_templates, :users, on_delete: :cascade
    add_index :finance_budget_templates, :user_id

    create_table :finance_budget_allocations do |t|
      # Category/envelope/percentage/zero-based lines (§6.1-6.4). Simple Spending Limit keeps using
      # finance_budgets.amount directly; it has no allocation rows.
      t.bigint :budget_id, null: false
      t.string :label, null: false
      t.string :category
      t.decimal :planned_amount, precision: 15, scale: 2, null: false
      t.string :kind
      t.integer :position, default: 0, null: false
      t.timestamps
    end
    add_foreign_key :finance_budget_allocations, :finance_budgets, column: :budget_id, on_delete: :cascade
    add_index :finance_budget_allocations, :budget_id

    create_table :finance_budget_goals do |t|
      # Goal-based budgeting (§6.5). One goal per budget - current progress is derived from real
      # transactions at read time (Finance::BudgetEngine.goal_status), never stored redundantly.
      t.bigint :budget_id, null: false
      t.decimal :target_amount, precision: 15, scale: 2, null: false
      t.date :target_date
      t.string :frequency
      t.timestamps
    end
    add_foreign_key :finance_budget_goals, :finance_budgets, column: :budget_id, on_delete: :cascade
    add_index :finance_budget_goals, :budget_id, unique: true

    create_table :finance_budget_revisions do |t|
      # Revision history (§12), snapshot-based rather than full event sourcing.
      t.bigint :budget_id, null: false
      t.bigint :changed_by_id, null: false
      t.jsonb :snapshot, default: {}, null: false
      t.string :reason
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_budget_revisions, :finance_budgets, column: :budget_id, on_delete: :cascade
    add_foreign_key :finance_budget_revisions, :users, column: :changed_by_id, on_delete: :cascade
    add_index :finance_budget_revisions, :budget_id
  end

  def down
    drop_table :finance_budget_revisions
    drop_table :finance_budget_goals
    drop_table :finance_budget_allocations
    drop_table :finance_budget_templates
    remove_index :finance_budgets, name: "index_finance_budgets_on_scope" if index_exists?(:finance_budgets, nil, name: "index_finance_budgets_on_scope")
    remove_check_constraint :finance_budgets, name: "finance_budgets_status"
    remove_check_constraint :finance_budgets, name: "finance_budgets_method"
    remove_foreign_key :finance_budgets, column: :parent_budget_id
    change_table :finance_budgets, bulk: true do |t|
      t.remove :name, :purpose, :method, :status, :currency, :parent_budget_id, :view_preference
    end
  end
end
```

Verified (isolated scratch Postgres, both directions): `up` then `down` then `up` again leaves the
same schema; a from-scratch `db:schema:load` plus this migration matches a plain `db:migrate` run.
