module Finance
  module MarketData
    # Orchestrates one asset's price: serve the shared cache if still fresh enough for the floor each
    # provider allows (market-data.json poll_floor_seconds), otherwise try providers in order
    # (Coinbase, then CoinGecko — spec §16 provider failover). A total failure never zeroes the price:
    # the last valid point is kept and marked stale (spec §13.3 "Do not automatically value the asset
    # at zero... Preserve the last valid price").
    module Synchronizer
      module_function

      def refresh!(asset_id)
        existing = Store.read(asset_id)
        floor = Domain::PROVIDERS.first&.dig("poll_floor_seconds") || 20
        return existing if existing && !existing.stale && existing.age_seconds < floor

        Providers.chain_for(asset_id).each do |provider|
          begin
            result = provider.fetch(asset_id: asset_id)
            return Store.write(PricePoint.new(asset_id: asset_id, price: result[:price], source: result[:source], fetched_at: result[:fetched_at], stale: false))
          rescue Providers::Unavailable
            next
          end
        end

        existing && Store.write(PricePoint.new(**existing.to_h.merge(stale: true)))
      end

      # Every held asset, refreshed through the same shared cache — one Synchronizer call per
      # distinct asset regardless of how many accounts or users hold it.
      def refresh_many!(asset_ids)
        asset_ids.uniq.to_h { |id| [id, refresh!(id)] }
      end
    end
  end
end
