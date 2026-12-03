module Finance
  module MarketData
    # A fetched or carried-forward price, always in USD (see Providers). Valuation.rb converts to a
    # person's display currency via the existing Fx engine.
    PricePoint = Data.define(:asset_id, :price, :source, :fetched_at, :stale) do
      def age_seconds(at: Time.current)
        (at - fetched_at).to_i
      end

      def status(at: Time.current)
        stale ? "stale" : Domain.pricing_status(age_seconds(at: at))
      end
    end

    # Shared, process-wide cache in front of the durable finance_market_prices table (spec §15.2/§15.3):
    # every user reads the same cached point for a given asset, so holding counts never multiply
    # upstream requests. The DB row is written at most once per Domain::SNAPSHOT_PERSIST_INTERVAL_SECONDS,
    # not on every refresh, to keep Neon write volume flat regardless of how often people view their
    # portfolio (spec §15.3).
    module Store
      module_function

      def cache_key(asset_id) = "market_data/price/#{asset_id}/usd"

      def read(asset_id)
        Rails.cache.read(cache_key(asset_id)) || from_record(MarketPrice.for_pair(asset_id, "USD").first)
      end

      def write(point)
        Rails.cache.write(cache_key(point.asset_id), point, expires_in: 10.minutes)
        persist(point) if due_for_snapshot?(point.asset_id)
        point
      end

      def from_record(record)
        return nil unless record
        PricePoint.new(asset_id: record.asset_id, price: record.price, source: record.source, fetched_at: record.fetched_at, stale: record.stale)
      end
      private_class_method :from_record

      def due_for_snapshot?(asset_id)
        last = MarketPrice.for_pair(asset_id, "USD").first
        last.nil? || (Time.current - last.updated_at) >= Domain::SNAPSHOT_PERSIST_INTERVAL_SECONDS
      end
      private_class_method :due_for_snapshot?

      def persist(point)
        record = MarketPrice.for_pair(point.asset_id, "USD").first_or_initialize(asset_id: point.asset_id, vs_currency: "USD")
        record.update!(price: point.price, source: point.source, fetched_at: point.fetched_at, stale: point.stale)
      rescue ActiveRecord::RecordInvalid
        nil # a transient invalid point (e.g. price not yet positive) never breaks the cached read path
      end
      private_class_method :persist
    end
  end
end
