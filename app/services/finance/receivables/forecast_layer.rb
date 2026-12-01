require "bigdecimal"

module Finance
  module Receivables
    # Layers receivable collections onto Finance::CashFlowForecast#to_h points. Additive only: the
    # forecast hash is never modified; this returns new series beside it.
    #
    #   ForecastLayer.new(forecast: forecast_hash, analysis: analysis_hash).call
    #   # => {available:, points: [{date:, base:, risk_adjusted:, scheduled:}], projected_risk_adjusted:, ...}
    module ForecastLayer
      module_function

      # The caller supplies a forecast built without linked receivable income. Scenarios can
      # provide a different cumulative collection amount for each date.
      def call(forecast:, analysis:, collections: nil)
        points = Array(forecast[:points])
        return {available: false, reason: forecast[:balance_available] ? "no_points" : "no_balance", points: []} if points.empty?
        schedule = analysis.dig(:risk_adjusted_forecast, :points).to_h { |point| [point[:date], point] }
        last = analysis.dig(:risk_adjusted_forecast, :points)&.last
        series = points.map do |point|
          date = point[:date].to_s
          row = schedule[date] || last
          expected = collections ? collections.call(date) : BigDecimal(row[:expected_cumulative])
          base = BigDecimal(point[:balance].to_s)
          {date: date, base: base, risk_adjusted: (base + expected).round(2),
           scheduled: (base + BigDecimal(row[:scheduled_face_value_cumulative])).round(2)}
        end
        {available: true, points: series, projected_base: series.last[:base], projected_risk_adjusted: series.last[:risk_adjusted],
         projected_scheduled: series.last[:scheduled], model: forecast[:method], label: "uncalibrated_estimate"}
      end
    end
  end
end
