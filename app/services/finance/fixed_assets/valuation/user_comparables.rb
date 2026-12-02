module Finance
  module FixedAssets
    module Valuation
      # Internal source: completed sales and asking prices the person typed in (the "Comparable sales you found" form).
      # The rows are the person's own input for this estimate; nothing is fetched from anywhere.
      class UserComparables < Provider
        MAX = 20
        KINDS = {"sold" => "completed_sale", "asking" => "asking_price", "completed_sale" => "completed_sale",
                 "asking_price" => "asking_price"}.freeze

        def initialize(rows, today:, currency:)
          @rows, @today, @currency = Array(rows).first(MAX), today, currency
        end

        def key = "user_comparables"
        def available? = true
        def internal? = true

        def fetch(_asset, _request)
          @rows.filter_map do |row|
            row = row.respond_to?(:to_unsafe_h) ? row.to_unsafe_h : row.to_h
            row = row.with_indifferent_access
            amount = Input.money(row[:amount])
            next unless amount.is_a?(BigDecimal) && amount.positive?
            date = Input.date(row[:date])
            date = nil unless date.is_a?(Date) && date <= @today
            label = row[:label].to_s.gsub(/\p{Cc}/, " ").squish.first(120).presence
            Evidence.new(kind: KINDS.fetch(row[:kind].to_s, "completed_sale"), source: key, attribution: label, label: label,
              amount: amount, currency: row[:currency].to_s.upcase.presence || @currency, observed_at: date,
              condition: row[:condition].to_s.squish.first(40).presence)
          rescue Evidence::Invalid
            nil
          end
        end
      end
    end
  end
end
