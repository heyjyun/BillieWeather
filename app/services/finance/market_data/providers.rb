require "json"
require "bigdecimal"

module Finance
  module MarketData
    module Providers
      class Unavailable < StandardError; end

      # Every provider fetches in USD only — crypto/USD is the pair every exchange reliably supports,
      # and converting USD to the person's display currency reuses the existing, already-tested
      # Fx::Valuation engine (spec §13.3) instead of guessing at non-USD trading-pair formats.
      class Coinbase
        ID = "coinbase"

        def initialize(http: Fx::Providers::Http)
          @http = http
        end

        def fetch(asset_id:)
          pair = Domain.provider_pair(asset_id, ID)
          raise Unavailable, "unsupported_pair" unless pair
          body = @http.get(URI("https://api.exchange.coinbase.com/products/#{pair}/ticker"))
          data = JSON.parse(body)
          price = data["price"]
          raise Unavailable, "invalid_price" if price.nil? || BigDecimal(price.to_s) <= 0
          {price: BigDecimal(price.to_s), source: ID, fetched_at: Time.now.utc}
        rescue Fx::Providers::Unavailable => e
          raise Unavailable, e.message
        rescue JSON::ParserError, ArgumentError, TypeError => e
          raise Unavailable, "invalid_payload_#{e.class.name}"
        end
      end

      class CoinGecko
        ID = "coingecko"

        def initialize(http: Fx::Providers::Http)
          @http = http
        end

        def fetch(asset_id:)
          coingecko_id = Domain.provider_pair(asset_id, ID)
          raise Unavailable, "unsupported_asset" unless coingecko_id
          uri = URI("https://api.coingecko.com/api/v3/simple/price")
          uri.query = URI.encode_www_form(ids: coingecko_id, vs_currencies: "usd")
          data = JSON.parse(@http.get(uri))
          price = data.dig(coingecko_id, "usd")
          raise Unavailable, "invalid_price" if price.nil? || BigDecimal(price.to_s) <= 0
          {price: BigDecimal(price.to_s), source: ID, fetched_at: Time.now.utc}
        rescue Fx::Providers::Unavailable => e
          raise Unavailable, e.message
        rescue JSON::ParserError, ArgumentError, TypeError => e
          raise Unavailable, "invalid_payload_#{e.class.name}"
        end
      end

      REGISTRY = {Coinbase::ID => Coinbase, CoinGecko::ID => CoinGecko}.freeze

      # Primary then fallback, in the order market-data.json declares (Coinbase, then CoinGecko),
      # skipping any provider that does not even know this asset's id.
      def self.chain_for(asset_id)
        Domain::PROVIDERS.filter_map do |provider|
          klass = REGISTRY[provider["id"]]
          klass.new if klass && Domain.provider_pair(asset_id, provider["id"])
        end
      end
    end
  end
end
