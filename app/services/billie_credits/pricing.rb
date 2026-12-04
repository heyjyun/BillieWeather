module BillieCredits
  # Usage pricing (phase 33): maps a feature to user-facing credit units through a versioned policy,
  # independent of provider cost (Ai::UsageMeter keeps provider cost). Users never see model routing.
  # Tariffs are developer-configured credit units (PolicyStore "pricing"); there is no money conversion
  # rate. While the pricing policy is inactive or a tariff is unset, the estimate is 0 and nothing is
  # charged. Feedback, corrections and learning are never chargeable.
  module Pricing
    module_function

    def estimate(feature:, quantity: 1)
      feature = feature.to_s
      tariff = Policy.pricing.dig("features", feature)
      free = Policy.free_feature?(feature)
      units = (!free && Policy.pricing["active"] == true && tariff && tariff["units"].is_a?(Integer)) ? tariff["units"] * Integer(quantity) : 0
      {feature: feature, tier: tariff&.fetch("tier", nil), units: units, chargeable: units.positive?,
       free: free, pricing_version: Policy.pricing_version, pricing_active: Policy.pricing["active"] == true}
    end
  end
end
