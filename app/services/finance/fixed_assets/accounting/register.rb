require "csv"
require "bigdecimal"

module Finance
  module FixedAssets
    module Accounting
      # Fixed asset register: one row per asset with its book figures at a day (100% of the asset, asset currency). Assets are duck-typed (id, name,
      # accounting hash or the legacy columns, acquired_on, status, currency).
      module Register
        COLUMNS = %i[asset_ref name classification acquisition_date in_service_date capitalized_cost method
          useful_life_months accumulated_depreciation net_book_value current_period_depreciation status currency
          engine_status].freeze
        FORMULA_PREFIXES = ["=", "+", "-", "@", "\t", "\r"].freeze

        module_function

        def rows(assets, on:)
          Array(assets).map { |asset| row(asset, on: on) }
        end

        def row(asset, on:)
          accounting = read(asset, :accounting)
          accounting = accounting.respond_to?(:to_h) ? accounting.to_h.transform_keys(&:to_s) : {}
          policy = Policy.from_asset(asset)
          engine = Engine.new(policy)
          # A disposed asset's figures stop at its disposal date (same rule as BookValue everywhere else).
          summary = BookValue.summary(asset, on: on, engine: engine)
          {
            asset_ref: presence(accounting["asset_ref"]),
            name: read(asset, :name),
            classification: policy.classification,
            acquisition_date: policy.capitalization_date || read(asset, :acquired_on),
            in_service_date: policy.in_service_date,
            capitalized_cost: policy.capitalized_cost,
            method: engine.depreciation_method,
            useful_life_months: policy.useful_life_months,
            accumulated_depreciation: summary[:accumulated_depreciation],
            net_book_value: summary[:net_book_value],
            current_period_depreciation: summary[:current_period_depreciation],
            status: read(asset, :status),
            currency: policy.currency,
            engine_status: engine.status
          }
        end

        # headers: an Array of row keys (labels = key names) or a Hash {key => label}, in column order.
        # Amounts are written with two decimals; dates as ISO 8601. Text cells that start with = + - @ (or a tab
        # / carriage return) get a leading single quote so spreadsheets do not run them as formulas. Numeric cells
        # are not prefixed: a negative amount is data, not a formula.
        def to_csv(rows, headers: COLUMNS)
          columns = headers.is_a?(Hash) ? headers.to_a : Array(headers).map { |key| [key, key.to_s] }
          CSV.generate do |csv|
            csv << columns.map { |_, label| neutralise(label.to_s) }
            rows.each do |row|
              row = row.transform_keys(&:to_sym)
              csv << columns.map { |key, _| cell(row[key.to_sym]) }
            end
          end
        end

        def cell(value)
          case value
          when nil then nil
          when BigDecimal then value.round(2).to_s("F").then { |s| s.match?(/\.\d\z/) ? "#{s}0" : s }
          when Float then format("%.2f", value)
          when Integer then value.to_s
          when Date, Time then value.iso8601
          else neutralise(value.to_s)
          end
        end

        def neutralise(text)
          text.start_with?(*FORMULA_PREFIXES) ? "'#{text}" : text
        end

        def read(asset, name) = asset.respond_to?(name) ? asset.public_send(name) : nil

        def presence(value)
          return if value.nil? || value.to_s.strip.empty?
          value
        end
      end
    end
  end
end
