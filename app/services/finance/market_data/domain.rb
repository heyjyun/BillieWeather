require "json"

module Finance
  module MarketData
    # Cryptocurrency asset registry + Market Data Engine configuration (spec §13.2/§15/§16). Reads
    # packages/finance-core/schema/crypto-assets.json and market-data.json the same way Fx::Registry
    # reads currencies.json — no database table for the registry itself (only holdings and the price
    # CACHE are persisted; see Finance::CryptoHolding / Finance::MarketPrice). The TS mirror is
    # packages/finance-core/src/marketData.ts + cryptoAssets.ts.
    module Domain
      ASSETS_PATH = Rails.root.join("packages/finance-core/schema/crypto-assets.json")
      CONFIG_PATH = Rails.root.join("packages/finance-core/schema/market-data.json")
      ASSETS_DATA = JSON.parse(File.read(ASSETS_PATH)).freeze
      CONFIG = JSON.parse(File.read(CONFIG_PATH)).freeze

      ASSETS = ASSETS_DATA.fetch("assets").map(&:freeze).freeze
      ASSETS_BY_ID = ASSETS.index_by { |a| a.fetch("id") }.freeze
      ASSETS_BY_SYMBOL = ASSETS.group_by { |a| a.fetch("symbol") }.freeze

      PROVIDERS = CONFIG.fetch("providers").freeze
      REFRESH_INTERVALS = CONFIG.fetch("refresh_intervals").freeze
      DEFAULT_REFRESH_INTERVAL = CONFIG.fetch("default_refresh_interval").freeze
      PRICING_STATUSES = CONFIG.fetch("pricing_statuses").freeze
      SNAPSHOT_PERSIST_INTERVAL_SECONDS = CONFIG.fetch("snapshot_persist_interval_seconds").freeze

      module_function

      def find_asset(id)
        ASSETS_BY_ID[id.to_s]
      end

      # Symbols are NOT a stable identifier (spec §13.2) — this is only for a "did you mean" UI hint,
      # never for joins/storage.
      def assets_for_symbol(symbol)
        ASSETS_BY_SYMBOL[symbol.to_s.upcase] || []
      end

      def provider_pair(asset_id, provider_id)
        find_asset(asset_id)&.dig("provider_ids", provider_id.to_s)
      end

      # Live(<10s) / Recent(<60s) / Cached(<5m) / Delayed(<30m) / Stale(older) / Unavailable(never fetched).
      def pricing_status(age_seconds)
        return "unavailable" if age_seconds.nil?
        PRICING_STATUSES.each do |status, bounds|
          max_age = bounds["max_age_seconds"]
          return status if max_age && age_seconds <= max_age
        end
        "stale"
      end

      def refresh_interval_seconds(key)
        REFRESH_INTERVALS.dig(key.to_s, "seconds")
      end
    end
  end
end
