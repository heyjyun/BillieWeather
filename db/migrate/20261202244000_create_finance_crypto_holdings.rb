# Additive. One row per (account, crypto asset) actually held. crypto_asset_id is the stable id from
# packages/finance-core/schema/crypto-assets.json (e.g. "btc"), never the ticker symbol alone — several
# unrelated tokens can share a symbol (spec §13.2). quantity is high-precision decimal, never a float.
class CreateFinanceCryptoHoldings < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_crypto_holdings do |t|
      t.bigint :bank_account_id, null: false
      t.bigint :user_id, null: false
      t.string :crypto_asset_id, limit: 20, null: false
      t.decimal :quantity, precision: 30, scale: 10, default: "0", null: false
      t.decimal :cost_basis, precision: 20, scale: 2
      t.timestamps
    end
    add_index :finance_crypto_holdings, [:bank_account_id, :crypto_asset_id], unique: true, name: "index_finance_crypto_holdings_on_account_and_asset"
    add_index :finance_crypto_holdings, :user_id
    add_check_constraint :finance_crypto_holdings, "quantity >= 0", name: "finance_crypto_holdings_quantity_non_negative"
    add_check_constraint :finance_crypto_holdings, "cost_basis IS NULL OR cost_basis >= 0", name: "finance_crypto_holdings_cost_basis_non_negative"
  end
end
