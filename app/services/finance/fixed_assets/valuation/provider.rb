module Finance
  module FixedAssets
    module Valuation
      # The interface every valuation source implements, internal or external (docs/handoff/fixed-assets/
      # VALUATION_PROVIDERS.md, "Adding a provider").
      #
      # - key:          stable machine name, also written to Evidence#source
      # - asset_types:  capabilities it covers (CAPABILITIES)
      # - available?:   whether it may be called now; unavailable_reason says why not (shown to the person)
      # - internal?:    true only for sources that read the person's own records/input inside BillieWeather.
      #                 External providers never receive the asset record: the engine passes `nil` as the asset and
      #                 only the sanitized Request (no sensitive identifiers).
      # - fetch(asset, request) → Array<Evidence>. Raise Provider::Error for an expected failure.
      class Provider
        CAPABILITIES = %w[real_estate vehicle equipment valuables other].freeze
        CATEGORY_CAPABILITY = {
          "real_estate" => "real_estate", "vehicle" => "vehicle", "equipment" => "equipment", "precious_metals" => "valuables",
          "other" => "other"
        }.freeze

        class Error < StandardError; end
        class Unavailable < Error; end

        def self.capability_for(category) = CATEGORY_CAPABILITY.fetch(category.to_s, "other")

        def key = raise(NotImplementedError)
        def asset_types = CAPABILITIES
        def supports?(capability) = asset_types.include?(capability.to_s)
        def available? = false
        def unavailable_reason = available? ? nil : "not_configured"
        def internal? = false

        def fetch(_asset, _request) = raise(NotImplementedError)

        def status = {key: key, available: available?, reason: unavailable_reason, internal: internal?}
      end
    end
  end
end
