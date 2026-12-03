module Finance
  # Thin, ergonomic front door onto the crypto asset registry (Finance::MarketData::Domain) — not an
  # ActiveRecord model; the registry itself is shared, versioned JSON, not per-user data.
  class CryptoAsset
    def self.all
      MarketData::Domain::ASSETS
    end

    def self.find(id)
      MarketData::Domain.find_asset(id)
    end

    def self.exists?(id)
      !find(id).nil?
    end
  end
end
