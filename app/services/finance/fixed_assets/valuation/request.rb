module Finance
  module FixedAssets
    module Valuation
      # What a valuation provider is allowed to see about an asset. Built only through `Request.for`, which copies an
      # allowlist of descriptive details (brand, model, year, mileage, size, condition…). Sensitive identifiers
      # (Taxonomy::SENSITIVE_KEYS: serial number, VIN, registration, property address, insurance policy) and private
      # free text (notes, description, location, insurer…) are never copied, and constructing a Request that
      # contains one raises SensitiveField, so no code path can hand them to an external provider. The asset's name,
      # note and location columns are not part of a Request either.
      class Request < Data.define(:capability, :category, :asset_type, :currency, :as_of, :attributes)
        PRIVATE_TEXT_KEYS = %w[notes description location insurer warranty_provider insurance_premium insurance_renewal_on
          warranty_until].freeze
        EXCLUDED_KEYS = (Taxonomy::SENSITIVE_KEYS + PRIVATE_TEXT_KEYS).uniq.freeze
        ALLOWED_KEYS = (Taxonomy::DETAIL_KEYS - EXCLUDED_KEYS).freeze

        class SensitiveField < ArgumentError; end

        def initialize(capability:, category:, asset_type:, currency:, as_of:, attributes: {})
          attrs = (attributes || {}).to_h.transform_keys(&:to_s)
          leaked = attrs.keys & EXCLUDED_KEYS
          raise SensitiveField, "not allowed in a provider request: #{leaked.join(", ")}" if leaked.any?
          unknown = attrs.keys - ALLOWED_KEYS
          raise ArgumentError, "unknown request attributes: #{unknown.join(", ")}" if unknown.any?
          raise ArgumentError, "unknown capability #{capability}" unless Provider::CAPABILITIES.include?(capability.to_s)
          super(
            capability: capability.to_s, category: category.to_s, asset_type: asset_type&.to_s, currency: currency.to_s,
            as_of: as_of, attributes: attrs.transform_values { |v| v.is_a?(String) ? v.dup.freeze : v }.freeze
          )
        end

        def self.for(asset, today:)
          details = asset.respond_to?(:details) ? asset.details.to_h.transform_keys(&:to_s) : {}
          new(capability: Provider.capability_for(asset.category), category: asset.category, asset_type: asset.try(:asset_type),
            currency: asset.currency, as_of: today, attributes: details.slice(*ALLOWED_KEYS).reject { |_, v| v.nil? || v.to_s.strip.empty? })
        end

        def to_h = super.merge(as_of: as_of&.iso8601)
      end
    end
  end
end
