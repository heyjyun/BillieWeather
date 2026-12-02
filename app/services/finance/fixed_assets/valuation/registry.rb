module Finance
  module FixedAssets
    module Valuation
      # The valuation sources the engine may ask, internal and external. Every real market-data provider is
      # registered as unavailable (no agreement, licence, credential or budget; scraping is not allowed). Tests and a
      # future authorized integration pass their own list to `new`.
      class Registry
        # Researched candidates (2026-12-02). Reasons are shown to the person; see VALUATION_PROVIDERS.md.
        EXTERNAL = [
          ExternalProvider.new(key: "ebay", asset_types: %w[equipment valuables other vehicle], reason: "partner_agreement_required"),
          ExternalProvider.new(key: "swappa", asset_types: %w[equipment], reason: "no_public_api"),
          ExternalProvider.new(key: "back_market", asset_types: %w[equipment], reason: "no_public_api"),
          ExternalProvider.new(key: "mpb", asset_types: %w[equipment], reason: "no_public_api"),
          ExternalProvider.new(key: "keh", asset_types: %w[equipment], reason: "no_public_api"),
          ExternalProvider.new(key: "kelley_blue_book", asset_types: %w[vehicle], reason: "commercial_license_required"),
          ExternalProvider.new(key: "edmunds", asset_types: %w[vehicle], reason: "commercial_license_required"),
          ExternalProvider.new(key: "chrono24", asset_types: %w[valuables], reason: "no_public_api"),
          ExternalProvider.new(key: "watchcharts", asset_types: %w[valuables], reason: "paid_api_not_authorized"),
          ExternalProvider.new(key: "zillow", asset_types: %w[real_estate], reason: "partner_agreement_required"),
          ExternalProvider.new(key: "redfin", asset_types: %w[real_estate], reason: "no_public_api"),
          ExternalProvider.new(key: "property_records", asset_types: %w[real_estate], reason: "jurisdiction_specific_not_configured")
        ].freeze

        def self.internal(today:, currency:, comparables: [])
          [UserComparables.new(comparables, today: today, currency: currency), AppraisalRecord.new, UserEstimateRecord.new]
        end

        def self.default(today:, currency:, comparables: [])
          new(internal(comparables: comparables, today: today, currency: currency) + EXTERNAL)
        end

        # External providers for an asset category, as shown on the page: [{key:, available:, reason:}].
        def self.providers_for(category)
          capability = Provider.capability_for(category)
          EXTERNAL.select { |p| p.supports?(capability) }.map { |p| p.status.slice(:key, :available, :reason) }
        end

        attr_reader :providers

        def initialize(providers)
          keys = providers.map(&:key)
          raise ArgumentError, "duplicate provider keys" if keys.uniq.size != keys.size
          @providers = providers.freeze
        end

        def for_capability(capability) = providers.select { |p| p.supports?(capability) }

        def external = providers.reject(&:internal?)
      end
    end
  end
end
