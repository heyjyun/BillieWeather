module Finance
  # Forecast Performance tab (docs/architecture/cash-flow-forecast-2.md §10): how well past forecasts
  # matched what actually happened, computed entirely from persisted Finance::ForecastOutcome rows.
  class ForecastPerformanceController < BaseController
    def show
      @performance = ForecastPerformance.summarize(current_user)
      @recent_feedback = ForecastFeedback.for_user(current_user).active.order(created_at: :desc).limit(10).includes(:forecast_snapshot)
    end
  end
end
