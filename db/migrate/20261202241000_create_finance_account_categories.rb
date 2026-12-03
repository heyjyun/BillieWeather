# Additive. User-organizational categories for ACCOUNTS (distinct from finance_categories, which is
# transaction income/expense/transfer classification, and distinct from account_type/account_subtype,
# which decide accounting treatment and is never touched by this table — spec §8). Two levels, mirrors
# Finance::FixedAssetCategory's shape. built_in_key marks a row seeded from the default template
# (liquid_assets|financial_assets|crypto_assets|liabilities|other) so "restore defaults" can recreate
# missing ones without touching a person's renamed/custom categories.
class CreateFinanceAccountCategories < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_account_categories do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, default: -> { "gen_random_uuid()" }, null: false
      t.bigint :parent_id
      t.string :built_in_key, limit: 30
      t.string :name, limit: 60, null: false
      t.integer :sort_order, default: 0, null: false
      t.boolean :hidden, default: false, null: false
      t.timestamps
    end
    add_index :finance_account_categories, "user_id, COALESCE(parent_id, (0)::bigint), lower((name)::text)",
      name: "index_finance_account_categories_on_owner_parent_name", unique: true
    add_index :finance_account_categories, [:id, :user_id], unique: true, name: "index_finance_account_categories_on_id_and_owner"
    add_index :finance_account_categories, :uuid, unique: true

    add_column :finance_bank_accounts, :account_category_id, :bigint
    add_column :finance_bank_accounts, :category_auto_assigned, :boolean, default: true, null: false
    add_index :finance_bank_accounts, :account_category_id
  end
end
