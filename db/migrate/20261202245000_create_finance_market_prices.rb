# Additive. Shared, global cache — one row per (asset, display currency) for ALL users, never one row
# per user (spec §15.2/§15.3: 10,000 people holding BTC share one market price, not 10,000 fetches or
# 10,000 rows). The in-memory/Rails.cache layer (app/services/finance/market_data/store.rb) serves the
# 30s-default display refresh; this table is only the durable fallback + history snapshot, written at
# most once per snapshot_persist_interval_seconds (market-data.json), not on every poll.
class CreateFinanceMarketPrices < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_market_prices do |t|
      t.string :asset_id, limit: 20, null: false
      t.string :vs_currency, limit: 10, null: false
      t.decimal :price, precision: 30, scale: 10, null: false
      t.string :source, limit: 40, null: false
      t.datetime :fetched_at, null: false
      t.boolean :stale, default: false, null: false
      t.timestamps
    end
    add_index :finance_market_prices, [:asset_id, :vs_currency], unique: true
    add_check_constraint :finance_market_prices, "price > 0", name: "finance_market_prices_price_positive"
  end
end
