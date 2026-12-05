module BillieCommand
  module Handlers
    # forecast.run: Finance::CashFlowForecast (the Forecast page's model), read without syncing balances.
    # Reports the lowest projected balance and the first day it falls below zero, if any.
    class ForecastRun < Base
      def run(step)
        days = step.params["days"] || 30
        result = Finance::CashFlowForecast.canonical(user: user, days: days).to_h(sync_balance: false)
        points = result[:points]
        lowest = points.min_by { |point| point[:balance] }
        shortfall = points.find { |point| point[:balance].negative? }
        warnings = result.fetch(:evidence_warnings)
        verdict = true if result[:balance_available] && shortfall
        verdict = false if !shortfall && points.any? && result[:balance_complete] && warnings.empty?
        Outcome.new(card: {type: "forecast", days: days, currency: result[:currency], balance_available: result[:balance_available],
                           current: result[:current_balance] && money(result[:current_balance]), projected: result[:projected_balance] && money(result[:projected_balance]),
                           lowest: lowest && {date: lowest[:date].iso8601, amount: money(lowest[:balance])}, shortfall_on: shortfall && shortfall[:date].iso8601,
                           shortfall: verdict, balance_complete: result[:balance_complete], evidence_warnings: warnings, method: result[:method].to_s,
                           series: points.each_slice([points.size / 30, 1].max).map(&:first).map { |point| {date: point[:date].iso8601, amount: money(point[:balance])} },
                           url: url(:finance_forecast)}.compact)
      end
    end
  end
end
