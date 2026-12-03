require "bigdecimal"

module Finance
  module FixedAssets
    module Accounting
      # The accounting inputs for one asset: the asset's `accounting` jsonb plus a few asset fields, normalised
      # into plain values (BigDecimal amounts, Date dates, Integer months). Nothing here is ever defaulted: a blank
      # input stays nil and the Engine reports it as missing. Values that cannot be parsed stay nil too and their
      # names are listed in `unparseable` so the Engine can report :invalid instead of :incomplete.
      class Policy < Data.define(
        :classification, :asset_category, :asset_type, :capitalized_cost, :capitalization_date, :in_service_date,
        :useful_life_months, :residual_value, :method, :declining_rate_percent, :total_units, :units_by_period,
        :business_use_percent, :opening_accumulated_depreciation, :opening_as_of, :convention, :currency,
        :unparseable
      )
        # Includes every classification the form offers (Taxonomy::CLASSIFICATIONS), so a personal-use asset with an
        # explicit accounting policy is depreciated like any other instead of being reported as invalid.
        CLASSIFICATIONS = %w[ppe investment_property inventory_like_other not_classified personal_use_asset other].freeze
        METHODS = %w[straight_line declining_balance double_declining units_of_production non_depreciable
          not_specified].freeze
        # elapsed_months: the original Fixed Assets convention (before the Accounting Engine): figures for a day count
        # the whole months elapsed since the in-service date (anniversary based), straight-line or double-declining.
        # Assets whose method comes from the legacy depreciation fields keep it, so their historical figures do not
        # change (docs/architecture/fixed-assets.md § Depreciation conventions); choosing a convention in Accounting
        # Details is the person's explicit opt-in to another one.
        CONVENTIONS = %w[full_month mid_month elapsed_months].freeze
        # Reporting-period rule (owner-approved 2026-12-02): an anniversary that falls on a period's first day counts in
        # that period, so consecutive periods add up. Nothing stored is recomputed: every figure is derived on demand and
        # each asset's convention stays as recorded (explicit changes are audited with the asset). Shown on Reports.
        PERIOD_RULE_SINCE = Date.new(2026, 12, 2)
        ELAPSED_METHODS = %w[straight_line double_declining].freeze
        DEFAULT_CONVENTION = "full_month"
        LAND_TYPES = %w[land].freeze
        # Legacy `depreciation_method` column → accounting method. Legacy declining was 2 / life (double-declining).
        LEGACY_METHODS = {
          "none" => "not_specified", "straight_line" => "straight_line", "declining_balance" => "double_declining"
        }.freeze

        AMOUNT_FIELDS = %i[capitalized_cost residual_value declining_rate_percent total_units business_use_percent
          opening_accumulated_depreciation].freeze
        DATE_FIELDS = %i[capitalization_date in_service_date opening_as_of].freeze
        STRING_FIELDS = %i[classification asset_category asset_type method convention currency].freeze
        private_constant :AMOUNT_FIELDS, :DATE_FIELDS, :STRING_FIELDS

        class << self
          # Builds a Policy from a hash with string or symbol keys. Unknown keys are ignored.
          def from_hash(hash)
            source = (hash || {}).to_h.transform_keys(&:to_s)
            bad = []
            values = {}
            STRING_FIELDS.each { |f| values[f] = string(source[f.to_s]) }
            AMOUNT_FIELDS.each { |f| values[f] = decimal(source[f.to_s], f, bad) }
            DATE_FIELDS.each { |f| values[f] = date(source[f.to_s], f, bad) }
            values[:useful_life_months] = integer(source["useful_life_months"], :useful_life_months, bad)
            values[:units_by_period] = units(source["units_by_period"], bad)
            values[:convention] ||= DEFAULT_CONVENTION
            new(**values, unparseable: bad.freeze)
          end

          # Reads `asset.accounting` and falls back to the legacy columns for keys that are blank there.
          # Duck-typed: any object answering some of these methods works (tests pass a Struct/OpenStruct).
          #
          # Legacy residual: the old depreciation fields treated a blank residual value as 0 (the legacy form made it
          # optional). Only when the method itself comes from the legacy column, a blank residual is read as 0 so
          # existing assets keep a book value. A method set in Accounting Details still requires the residual.
          # The asset's own `asset_type` (Taxonomy key) is the fallback for land detection.
          def from_asset(asset)
            accounting = read(asset, :accounting)
            accounting = accounting.respond_to?(:to_h) ? accounting.to_h.transform_keys(&:to_s) : {}
            legacy_method = read(asset, :depreciation_method)
            fallback = {
              "asset_category" => read(asset, :category),
              "capitalized_cost" => read(asset, :cost_basis),
              "in_service_date" => read(asset, :acquired_on),
              "useful_life_months" => read(asset, :useful_life_months),
              "residual_value" => read(asset, :residual_value),
              "method" => legacy_method.nil? ? nil : LEGACY_METHODS.fetch(legacy_method.to_s, legacy_method.to_s),
              "currency" => read(asset, :currency),
              "asset_type" => read(asset, :asset_type)
            }
            merged = accounting.dup
            legacy_method_used = blank?(merged["method"]) && LEGACY_METHODS.key?(legacy_method.to_s) &&
              legacy_method.to_s != "none"
            fallback["residual_value"] = 0 if legacy_method_used && blank?(fallback["residual_value"])
            opening = !blank?(merged["opening_accumulated_depreciation"]) || !blank?(merged["opening_as_of"])
            fallback["convention"] = "elapsed_months" if legacy_method_used && !opening
            fallback.each { |key, value| merged[key] = value if blank?(merged[key]) }
            from_hash(merged)
          end

          private

          def read(asset, name) = asset.respond_to?(name) ? asset.public_send(name) : nil

          def blank?(value) = value.nil? || (value.respond_to?(:empty?) && value.empty?) ||
            (value.is_a?(String) && value.strip.empty?)

          def string(value)
            return if blank?(value)
            value.to_s.strip
          end

          def decimal(value, field, bad)
            return if blank?(value)
            parsed = case value
            when BigDecimal then value
            when Integer then BigDecimal(value)
            when Numeric then BigDecimal(value.to_s)
            else BigDecimal(value.to_s.strip, exception: false)
            end
            bad << field if parsed.nil? || !parsed.finite?
            parsed&.finite? ? parsed : nil
          end

          def integer(value, field, bad)
            number = decimal(value, field, bad)
            return if number.nil?
            return number.to_i if number.frac.zero?
            bad << field
            nil
          end

          def date(value, field, bad)
            return if blank?(value)
            return value.to_date if value.respond_to?(:to_date) && !value.is_a?(String)
            Date.iso8601(value.to_s.strip)
          rescue ArgumentError # includes Date::Error
            bad << field
            nil
          end

          def units(value, bad)
            return {} if blank?(value)
            unless value.respond_to?(:to_h)
              bad << :units_by_period
              return {}
            end
            value.to_h.each_with_object({}) do |(period, amount), out|
              key = period.to_s.strip
              number = decimal(amount, :units_by_period, bad)
              if key.match?(/\A\d{4}-(0[1-9]|1[0-2])\z/) && number
                out[key] = number
              else
                bad << :units_by_period unless bad.include?(:units_by_period)
              end
            end.freeze
          end
        end

        def land? = LAND_TYPES.include?(asset_type.to_s.downcase)
        def full_month? = convention == "full_month"
        def elapsed_months? = convention == "elapsed_months"
        def opening? = !opening_accumulated_depreciation.nil? || !opening_as_of.nil?
      end
    end
  end
end
