module Finance
  # Crypto asset lookup and live valuation for the website's Accounts & Assets page (spec §13/§16).
  class MarketDataController < BaseController
    def assets
      query = params[:q].to_s.strip.downcase
      assets = MarketData::Domain::ASSETS
      assets = assets.select { |a| a["symbol"].downcase.include?(query) || a["name"].downcase.include?(query) } if query.present?
      render json: {assets: assets.first(30)}
    end

    # Raw USD spot prices for a set of assets (the client applies its own FX/quantity math — see
    # Finance::MarketData::Valuation for the account-level equivalent used server-side).
    def prices
      asset_ids = Array(params[:asset_ids]).first(50)
      rows = asset_ids.map do |asset_id|
        point = MarketData::Synchronizer.refresh!(asset_id)
        {asset_id: asset_id, price_usd: point&.price&.to_s("F"), source: point&.source, status: point&.status || "unavailable",
         last_updated: point&.fetched_at}
      end
      render json: {prices: rows, refresh_interval: MarketData::Domain::DEFAULT_REFRESH_INTERVAL}
    end
  end
end
