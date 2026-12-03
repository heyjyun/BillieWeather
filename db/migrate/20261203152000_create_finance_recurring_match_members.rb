class CreateFinanceRecurringMatchMembers < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_recurring_match_members do |t|
      t.bigint :user_id, null: false
      t.bigint :recurring_rule_id, null: false
      t.bigint :primary_transaction_id, null: false
      t.bigint :transaction_id, null: false
      t.index :recurring_rule_id
      t.index :primary_transaction_id
      t.index :transaction_id, unique: true
    end
    # The primary row's existing rule/date link identifies the occurrence. Both ends must belong
    # to the same ledger owner, and removal of the primary releases every member of the match.
    add_foreign_key :finance_recurring_match_members, :finance_recurring_rules,
      column: [:recurring_rule_id, :user_id], primary_key: [:id, :user_id], on_delete: :cascade
    %i[primary_transaction_id transaction_id].each do |column|
      add_foreign_key :finance_recurring_match_members, :finance_transactions,
        column: [column, :user_id], primary_key: [:id, :user_id], on_delete: :cascade
    end
  end
end
