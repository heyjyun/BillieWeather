require "bigdecimal"

module Finance
  module Receivables
    # Receivables-driven cash-flow scenarios for the Scenario Analysis tab. Each scenario is a
    # cumulative-collections function of the day offset from as_of, layered onto the same base
    # Finance::CashFlowForecast (which already carries the income/expense adjustments).
    class Scenarios
      KEYS = %w[no_collections expected top_risk_not_collected all_on_time delayed_30].freeze
      TOP_RISK = 3

      def initialize(analysis:)
        @analysis = analysis
        @as_of = analysis.as_of
        @rows = analysis.scored_rows.select { |row| row[:open] }
      end

      # Up to TOP_RISK open invoices with the largest expected loss; unscored ones by age, then amount.
      def top_risk
        @top_risk ||= @rows.sort_by do |row|
          loss = row[:score]&.scored ? row[:base_outstanding] * (1 - row[:score].eventual_probability).to_d : BigDecimal(0)
          [row[:score]&.scored ? 0 : 1, -loss, -row[:days_overdue], -row[:base_outstanding]]
        end.first(TOP_RISK)
      end

      def collections(key)
        case key
        when "no_collections" then ->(_day) { BigDecimal(0) }
        when "expected" then ->(day) { expected(@rows, day) }
        when "top_risk_not_collected" then ->(day) { expected(@rows - top_risk, day) }
        when "delayed_30" then ->(day) { expected(@rows, day - 30) }
        when "all_on_time"
          ->(day) {
            @rows.sum(BigDecimal(0)) do |row|
              invoice = row[:invoice]
              collect_on = [invoice.due_on, @as_of + 1, (invoice.collection_hold_until + 1 if invoice.on_hold?(@as_of))].compact.max
              ((collect_on - @as_of).to_i <= day) ? row[:base_outstanding] : BigDecimal(0)
            end
          }
        else raise ArgumentError, "unknown scenario #{key}"
        end
      end

      # [{key:, projected:, difference:, layer:}] against a CashFlowForecast hash.
      def compare(forecast)
        base = nil
        KEYS.map do |key|
          function = collections(key)
          layer = ForecastLayer.call(forecast: forecast, analysis: @analysis.to_h, collections: ->(date) { function.call((Date.iso8601(date) - @as_of).to_i) })
          projected = layer[:available] ? layer[:projected_risk_adjusted] : nil
          base ||= projected
          {key: key, projected: projected, difference: (projected - base if projected && base), layer: layer}
        end
      end

      private

      def expected(rows, day)
        return BigDecimal(0) if day <= 0
        rows.sum(BigDecimal(0)) { |row| row[:score]&.scored ? row[:base_outstanding] * row[:score].probability(day).to_d : BigDecimal(0) }
      end
    end
  end
end
