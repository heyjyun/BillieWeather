# Additive. Reuses the existing Finance::Tag (finance_tags), currently joined only to transactions via
# finance_transaction_tags — this adds the account-side join so a tag is one reusable list shared by both,
# rather than a second, duplicate tag concept for accounts (spec §10: "Reusable across accounts").
class CreateFinanceAccountTags < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_account_tags, primary_key: [:account_id, :tag_id], force: :cascade do |t|
      t.bigint :account_id, null: false
      t.bigint :tag_id, null: false
      t.bigint :user_id, null: false
    end
    add_index :finance_account_tags, :tag_id
    add_index :finance_account_tags, [:user_id, :tag_id], name: "index_finance_account_tags_on_owner_tag"
  end
end
