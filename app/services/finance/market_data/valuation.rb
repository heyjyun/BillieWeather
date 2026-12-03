require "bigdecimal"

module Finance
  module MarketData
    # Holding quantity x latest valid market price x applicable FX conversion (spec §13.3), reusing
    # the existing, already-tested Fx::Valuation for the FX leg instead of a second conversion path.
    class Valuation
      def initialize(display_currency:)
        @display_currency = display_currency
        snapshot = Fx::Store.new.latest(on: Date.current)
        @fx = snapshot && Fx::Valuation.new(snapshot: snapshot, on: Date.current)
      end

      def value_for(holding)
        point = Synchronizer.refresh!(holding.crypto_asset_id)
        return incomplete(holding, point) unless point
        converted = convert(point.price * holding.quantity)
        {asset_id: holding.crypto_asset_id, symbol: holding.symbol, quantity: holding.quantity.to_s("F"),
         value: converted, currency: @display_currency, source: point.source, status: point.status,
         last_updated: point.fetched_at, complete: !converted.nil?}
      end

      # Mark the aggregate incomplete whenever any one holding's price is unavailable or
      # unconvertible, rather than silently summing a partial total (spec §13.3).
      def value_for_account(holdings)
        rows = holdings.map { |h| value_for(h) }
        complete = rows.all? { |r| r[:complete] }
        total = complete ? rows.sum { |r| BigDecimal(r[:value].to_s) }.to_s("F") : nil
        {rows: rows, total: total, currency: @display_currency, complete: complete}
      end

      private

      def convert(usd_amount)
        return usd_amount.to_s("F") if @display_currency == "USD"
        return nil unless @fx
        @fx.convert(amount: usd_amount, from: "USD", to: @display_currency)[:converted_amount]
      end

      def incomplete(holding, point)
        {asset_id: holding.crypto_asset_id, symbol: holding.symbol, quantity: holding.quantity.to_s("F"),
         value: nil, currency: @display_currency, source: point&.source, status: "unavailable",
         last_updated: point&.fetched_at, complete: false}
      end
    end
  end
end
