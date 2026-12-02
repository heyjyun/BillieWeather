module Finance
  module FixedAssets
    module Valuation
      # A real market-data provider that is registered but cannot be used: there is no commercial agreement, licence,
      # credential or budget for it, and scraping is not allowed. It is listed so the person sees why it is not used.
      # An authorized integration subclasses Provider (see VALUATION_PROVIDERS.md) instead of changing this class.
      class ExternalProvider < Provider
        REASONS = %w[partner_agreement_required no_public_api commercial_license_required paid_api_not_authorized
          jurisdiction_specific_not_configured].freeze

        attr_reader :key, :asset_types, :unavailable_reason

        def initialize(key:, asset_types:, reason:)
          raise ArgumentError, "unknown reason #{reason}" unless REASONS.include?(reason)
          raise ArgumentError, "unknown asset type" unless (asset_types - CAPABILITIES).empty?
          @key, @asset_types, @unavailable_reason = key.freeze, asset_types.freeze, reason.freeze
          freeze
        end

        def available? = false

        def fetch(_asset, _request) = raise(Unavailable, "#{key}: #{unavailable_reason}")
      end
    end
  end
end
