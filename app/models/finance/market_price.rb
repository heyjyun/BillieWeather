module Finance
  # The shared, global price cache (spec §15.2) — one row per (asset, display currency) for every
  # user, never per-user. The durable fallback/history layer behind Finance::MarketData::Store's
  # in-process cache.
  class MarketPrice < ActiveRecord::Base
    self.table_name = "finance_market_prices"

    validates :asset_id, :vs_currency, :source, presence: true
    validates :price, numericality: {greater_than: 0}
    validates :vs_currency, length: {within: 3..10}

    scope :for_pair, ->(asset_id, vs_currency) { where(asset_id: asset_id, vs_currency: vs_currency) }

    def age_seconds(at: Time.current)
      (at - fetched_at).to_i
    end

    # A provider failure flips `stale` even if the last successful fetch was recent, so a dead feed
    # never keeps reporting "Live" on borrowed time (spec §16: "Only display Live when the actual
    # data connection and freshness justify that status").
    def status(at: Time.current)
      return "stale" if stale?
      Finance::MarketData::Domain.pricing_status(age_seconds(at: at))
    end
  end
end
