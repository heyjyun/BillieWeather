# Additive. Persistent, explicitly-authorized standing tagging rules ("always apply tag X to future
# transactions matching merchant/category/account/project Y") — the gap the Categories redesign
# (c72f995a, 95bf5257, f97376d0, 825248dc) deliberately left open; see
# app/services/billie_command/handlers/tag_apply.rb's header comment and
# app/models/finance/tag_rule.rb for the full design rationale.
#
# One row = one tag + one condition (merchant_key and/or category and/or bank_account_id and/or
# project_id — any combination, AND'ed together, at least one required). Multiple tags under the same
# condition are multiple rows: the same "one row, not a list" precedent Finance::MerchantRule already
# uses for merchant -> category. Deleting the tag/account/project a rule is scoped to removes the rule
# with it (on_delete: :cascade) — a rule with a dangling condition makes no sense, and this matches
# finance_transaction_tags' own cascade-on-either-side precedent (db/migrate/20261116000100).
#
# finance_tag_rule_suppressions: "this person explicitly removed a rule-added tag from this one
# transaction; don't silently re-add it." Mirrors Finance::MerchantRule's "an explicit choice always
# wins" precedent, but per (rule, transaction) pair rather than per merchant, so a *different* rule that
# also produces the same tag is unaffected (tags are independent/multiple, never exclusive).
class CreateFinanceTagRules < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_tag_rules do |t|
      t.references :user, null: false, foreign_key: true
      t.bigint :tag_id, null: false
      t.string :merchant_key
      t.string :category
      t.bigint :bank_account_id
      t.bigint :project_id
      t.boolean :active, null: false, default: true
      t.timestamps
    end
    add_foreign_key :finance_tag_rules, :finance_tags, column: :tag_id, on_delete: :cascade
    add_foreign_key :finance_tag_rules, :finance_bank_accounts, column: :bank_account_id, on_delete: :cascade
    add_foreign_key :finance_tag_rules, :finance_projects, column: :project_id, on_delete: :cascade
    # t.references :user already added an index on user_id; tag_id needs its own since it is a plain
    # t.bigint above (not a t.references), to keep the cascade's reverse lookup fast.
    add_index :finance_tag_rules, :tag_id
    add_index :finance_tag_rules, "user_id, tag_id, COALESCE(merchant_key, ''), COALESCE(category, ''), COALESCE(bank_account_id, 0), COALESCE(project_id, 0)",
      unique: true, name: "index_finance_tag_rules_on_owner_tag_conditions"
    add_check_constraint :finance_tag_rules,
      "merchant_key IS NOT NULL OR category IS NOT NULL OR bank_account_id IS NOT NULL OR project_id IS NOT NULL",
      name: "finance_tag_rules_condition_present"

    create_table :finance_tag_rule_suppressions do |t|
      t.references :user, null: false, foreign_key: true
      t.bigint :tag_rule_id, null: false
      t.bigint :transaction_id, null: false
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_tag_rule_suppressions, :finance_tag_rules, column: :tag_rule_id, on_delete: :cascade
    add_foreign_key :finance_tag_rule_suppressions, :finance_transactions, column: :transaction_id, on_delete: :cascade
    add_index :finance_tag_rule_suppressions, [:tag_rule_id, :transaction_id], unique: true, name: "index_finance_tag_rule_suppressions_on_rule_transaction"
    add_index :finance_tag_rule_suppressions, :transaction_id
  end
end
