module ClientApi
  module V1
    # Native/mobile crypto price feed (spec §13/§16) — same shared cache as the website
    # (Finance::MarketData::Synchronizer/Store), so a native client never opens a second upstream
    # connection for the same asset.
    class MarketDataController < BaseController
      before_action :authenticate_client!

      def prices
        asset_ids = Array(params[:asset_ids]).first(50)
        rows = asset_ids.map do |asset_id|
          point = Finance::MarketData::Synchronizer.refresh!(asset_id)
          {asset_id: asset_id, price_usd: point&.price&.to_s("F"), source: point&.source, status: point&.status || "unavailable",
           last_updated: point&.fetched_at}
        end
        render json: {prices: rows, refresh_interval: Finance::MarketData::Domain::DEFAULT_REFRESH_INTERVAL}
      end
    end
  end
end
