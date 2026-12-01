# Fixed Assets (docs/architecture/fixed-assets.md): physical assets the person owns, their valuation
# history, the loan accounts that finance them, their income and costs, and links to real transactions.
#
# Purely additive: six new owner-scoped tables, nothing existing changes. `change` is reversible.
# Every reference carries the owner (composite foreign keys on [id, user_id], invariant I-7), so an asset
# can never point at another person's loan account, transaction, recurring rule or category.
#
# Single source of truth: a loan stays a Finance::BankAccount (its balance comes from the ledger) and a
# payment or rent stays a Finance::Transaction. The link tables only say which asset they belong to, and
# each loan account / transaction can belong to at most one asset, so nothing is counted twice.
class CreateFinanceFixedAssets < ActiveRecord::Migration[8.1]
  MONEY_LIMIT = "10000000000000"

  def change
    create_table :finance_fixed_asset_categories do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :parent_id
      t.string :base_category, limit: 30, null: false
      t.string :name, limit: 60, null: false
      t.timestamps
    end
    add_foreign_key :finance_fixed_asset_categories, :users, on_delete: :cascade
    add_index :finance_fixed_asset_categories, :uuid, unique: true
    add_index :finance_fixed_asset_categories, [:id, :user_id], unique: true, name: "index_finance_fixed_asset_categories_on_id_and_owner"
    add_index :finance_fixed_asset_categories, "user_id, COALESCE(parent_id, 0), lower((name)::text)", unique: true, name: "index_finance_fixed_asset_categories_on_owner_parent_name"
    add_foreign_key :finance_fixed_asset_categories, :finance_fixed_asset_categories, column: [:parent_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_fixed_asset_categories_parent_owner"
    add_check_constraint :finance_fixed_asset_categories, "base_category IN ('real_estate', 'vehicle', 'equipment', 'precious_metals', 'other')", name: "finance_fixed_asset_categories_base"

    create_table :finance_fixed_assets do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.string :name, limit: 100, null: false
      t.string :category, limit: 30, null: false
      t.bigint :custom_category_id
      t.string :usage, limit: 20, null: false, default: "personal"
      t.string :currency, limit: 3, null: false
      t.decimal :ownership_percent, precision: 7, scale: 4, null: false, default: 100
      t.string :location, limit: 200
      t.date :acquired_on
      # Unknown stays NULL: never 0.
      t.decimal :purchase_price, precision: 15, scale: 2
      t.decimal :acquisition_costs, precision: 15, scale: 2
      t.string :depreciation_method, limit: 20, null: false, default: "none"
      t.integer :useful_life_months
      t.decimal :residual_value, precision: 15, scale: 2
      t.boolean :include_in_net_worth, null: false, default: true
      t.datetime :archived_at
      t.date :disposed_on
      t.decimal :disposal_price, precision: 15, scale: 2
      t.decimal :disposal_costs, precision: 15, scale: 2
      t.text :note
      t.integer :sort_order, null: false, default: 0
      t.timestamps
    end
    add_foreign_key :finance_fixed_assets, :users, on_delete: :cascade
    add_foreign_key :finance_fixed_assets, :finance_fixed_asset_categories, column: [:custom_category_id, :user_id], primary_key: [:id, :user_id],
      name: "fk_finance_fixed_assets_custom_category_owner"
    add_index :finance_fixed_assets, :uuid, unique: true
    add_index :finance_fixed_assets, [:id, :user_id], unique: true, name: "index_finance_fixed_assets_on_id_and_owner"
    add_index :finance_fixed_assets, [:user_id, :archived_at, :sort_order], name: "index_finance_fixed_assets_on_owner_listing"
    add_index :finance_fixed_assets, [:custom_category_id, :user_id], name: "index_finance_fixed_assets_on_custom_category"
    add_check_constraint :finance_fixed_assets, "category IN ('real_estate', 'vehicle', 'equipment', 'precious_metals', 'other')", name: "finance_fixed_assets_category"
    add_check_constraint :finance_fixed_assets, "usage IN ('personal', 'income_producing')", name: "finance_fixed_assets_usage"
    add_check_constraint :finance_fixed_assets, "currency ~ '^[A-Z]{3}$'", name: "finance_fixed_assets_currency"
    add_check_constraint :finance_fixed_assets, "ownership_percent > 0 AND ownership_percent <= 100", name: "finance_fixed_assets_ownership"
    add_check_constraint :finance_fixed_assets, "depreciation_method IN ('none', 'straight_line', 'declining_balance')", name: "finance_fixed_assets_depreciation_method"
    add_check_constraint :finance_fixed_assets, "useful_life_months IS NULL OR (useful_life_months >= 1 AND useful_life_months <= 1200)", name: "finance_fixed_assets_useful_life"
    %i[purchase_price acquisition_costs residual_value disposal_price disposal_costs].each do |column|
      add_check_constraint :finance_fixed_assets, "#{column} IS NULL OR (#{column} >= 0 AND #{column} < #{MONEY_LIMIT})", name: "finance_fixed_assets_#{column}"
    end
    add_check_constraint :finance_fixed_assets, "disposed_on IS NOT NULL OR (disposal_price IS NULL AND disposal_costs IS NULL)", name: "finance_fixed_assets_disposal"

    create_table :finance_fixed_asset_valuations do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :fixed_asset_id, null: false
      t.date :valued_on, null: false
      t.decimal :amount, precision: 15, scale: 2, null: false
      t.string :source, limit: 20, null: false, default: "manual"
      t.string :note, limit: 200
      t.timestamps
    end
    add_foreign_key :finance_fixed_asset_valuations, :users, on_delete: :cascade
    add_foreign_key :finance_fixed_asset_valuations, :finance_fixed_assets, column: [:fixed_asset_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_fixed_asset_valuations_asset_owner"
    add_index :finance_fixed_asset_valuations, :uuid, unique: true
    add_index :finance_fixed_asset_valuations, [:fixed_asset_id, :user_id, :valued_on], name: "index_finance_fixed_asset_valuations_on_asset_date"
    add_check_constraint :finance_fixed_asset_valuations, "amount >= 0 AND amount < #{MONEY_LIMIT}", name: "finance_fixed_asset_valuations_amount"
    add_check_constraint :finance_fixed_asset_valuations, "source IN ('manual', 'appraisal', 'market_estimate', 'purchase_price', 'tax_assessment', 'ai_suggestion', 'other')",
      name: "finance_fixed_asset_valuations_source"

    create_table :finance_fixed_asset_liabilities do |t|
      t.bigint :user_id, null: false
      t.bigint :fixed_asset_id, null: false
      t.bigint :bank_account_id, null: false
      t.decimal :original_principal, precision: 15, scale: 2
      t.timestamps
    end
    add_foreign_key :finance_fixed_asset_liabilities, :users, on_delete: :cascade
    add_foreign_key :finance_fixed_asset_liabilities, :finance_fixed_assets, column: [:fixed_asset_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_fixed_asset_liabilities_asset_owner"
    add_foreign_key :finance_fixed_asset_liabilities, :finance_bank_accounts, column: [:bank_account_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_fixed_asset_liabilities_account_owner"
    # One loan account belongs to at most one asset: its balance can never be counted twice.
    add_index :finance_fixed_asset_liabilities, [:user_id, :bank_account_id], unique: true, name: "index_finance_fixed_asset_liabilities_on_owner_account"
    add_index :finance_fixed_asset_liabilities, [:fixed_asset_id, :user_id], name: "index_finance_fixed_asset_liabilities_on_asset"
    add_check_constraint :finance_fixed_asset_liabilities, "original_principal IS NULL OR (original_principal > 0 AND original_principal < #{MONEY_LIMIT})",
      name: "finance_fixed_asset_liabilities_principal"

    create_table :finance_fixed_asset_cash_flows do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :fixed_asset_id, null: false
      t.string :kind, limit: 30, null: false
      t.decimal :amount, precision: 15, scale: 2, null: false
      t.string :frequency, limit: 20, null: false, default: "monthly"
      t.date :starts_on
      t.date :ends_on
      # Maintenance and recurring-cost reminders: the next date the person wants to be reminded.
      t.date :next_due_on
      # When the person turned the item into a Recurring & Bills rule, the rule is the one that posts and
      # forecasts it; the asset only refers to it.
      t.bigint :recurring_rule_id
      t.string :note, limit: 200
      t.timestamps
    end
    add_foreign_key :finance_fixed_asset_cash_flows, :users, on_delete: :cascade
    add_foreign_key :finance_fixed_asset_cash_flows, :finance_fixed_assets, column: [:fixed_asset_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_fixed_asset_cash_flows_asset_owner"
    add_foreign_key :finance_fixed_asset_cash_flows, :finance_recurring_rules, column: [:recurring_rule_id, :user_id], primary_key: [:id, :user_id],
      name: "fk_finance_fixed_asset_cash_flows_rule_owner"
    add_index :finance_fixed_asset_cash_flows, :uuid, unique: true
    add_index :finance_fixed_asset_cash_flows, [:fixed_asset_id, :user_id], name: "index_finance_fixed_asset_cash_flows_on_asset"
    add_index :finance_fixed_asset_cash_flows, [:user_id, :next_due_on], name: "index_finance_fixed_asset_cash_flows_on_owner_due"
    add_index :finance_fixed_asset_cash_flows, [:recurring_rule_id, :user_id], unique: true, where: "recurring_rule_id IS NOT NULL", name: "index_finance_fixed_asset_cash_flows_on_rule"
    add_check_constraint :finance_fixed_asset_cash_flows,
      "kind IN ('rental_income', 'other_income', 'operating_expense', 'maintenance', 'insurance', 'property_tax', 'debt_service', 'capital_improvement', 'other_expense')",
      name: "finance_fixed_asset_cash_flows_kind"
    add_check_constraint :finance_fixed_asset_cash_flows, "frequency IN ('monthly', 'quarterly', 'annually', 'one_time')", name: "finance_fixed_asset_cash_flows_frequency"
    add_check_constraint :finance_fixed_asset_cash_flows, "amount > 0 AND amount < #{MONEY_LIMIT}", name: "finance_fixed_asset_cash_flows_amount"
    add_check_constraint :finance_fixed_asset_cash_flows, "ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on", name: "finance_fixed_asset_cash_flows_dates"

    create_table :finance_fixed_asset_transactions do |t|
      t.bigint :user_id, null: false
      t.bigint :fixed_asset_id, null: false
      t.bigint :transaction_id, null: false
      t.string :role, limit: 30, null: false
      t.timestamps
    end
    add_foreign_key :finance_fixed_asset_transactions, :users, on_delete: :cascade
    add_foreign_key :finance_fixed_asset_transactions, :finance_fixed_assets, column: [:fixed_asset_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_fixed_asset_transactions_asset_owner"
    add_foreign_key :finance_fixed_asset_transactions, :finance_transactions, column: [:transaction_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_fixed_asset_transactions_transaction_owner"
    # One transaction belongs to at most one asset.
    add_index :finance_fixed_asset_transactions, [:user_id, :transaction_id], unique: true, name: "index_finance_fixed_asset_transactions_on_owner_transaction"
    add_index :finance_fixed_asset_transactions, [:fixed_asset_id, :user_id], name: "index_finance_fixed_asset_transactions_on_asset"
    add_check_constraint :finance_fixed_asset_transactions,
      "role IN ('income', 'operating_expense', 'debt_service', 'capital_improvement', 'acquisition', 'disposal')", name: "finance_fixed_asset_transactions_role"
  end
end
