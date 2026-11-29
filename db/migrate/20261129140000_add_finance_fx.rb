class AddFinanceFx < ActiveRecord::Migration[8.0]
  def change
    create_table :finance_fx_snapshots, id: :string, limit: 64 do |t|
      t.date :effective_on, null: false
      t.datetime :synchronized_at, null: false
      t.jsonb :payload, null: false
      t.index [:effective_on, :synchronized_at], name: "index_fx_snapshots_as_of"
      t.check_constraint "length(id) = 64 AND payload->>'id' = id AND jsonb_typeof(payload->'rates') = 'object'", name: "finance_fx_snapshot_shape"
    end
    create_table :finance_fx_sync_states, id: :string do |t|
      t.jsonb :details, null: false
    end
    add_column :finance_books, :fx_auto_refresh, :boolean, default: true, null: false
    add_column :finance_books, :fx_show_original, :boolean, default: true, null: false
    add_column :finance_books, :fx_show_change, :boolean, default: false, null: false

    # Additional currency pockets are dated observations. The main ledger balance stays in its existing field.
    create_table :finance_currency_balances do |t|
      t.references :bank_account, null: false, foreign_key: {to_table: :finance_bank_accounts, on_delete: :cascade}
      t.string :currency, limit: 3, null: false
      t.decimal :amount, precision: 28, scale: 4, null: false
      t.date :observed_on, null: false
      t.timestamps
      t.index [:bank_account_id, :currency, :observed_on], unique: true, name: "index_currency_balances_observation"
    end
    add_column :finance_transactions, :source_currency, :string, limit: 3
    add_column :finance_transactions, :settlement_fx, :jsonb
    add_column :finance_transactions, :confirmed_fx, :jsonb
    add_column :finance_transaction_links, :fx_details, :jsonb
  end
end
