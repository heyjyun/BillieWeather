module Finance
  # Forecast Performance tab (docs/architecture/cash-flow-forecast-2.md §10): how well past forecasts
  # matched what actually happened, computed entirely from persisted Finance::ForecastOutcome rows.
  class ForecastPerformanceController < BaseController
    def show
      @performance = ForecastPerformance.summarize(current_user)
      @recent_feedback = ForecastFeedback.for_user(current_user).active.order(created_at: :desc).limit(10).includes(:forecast_snapshot)
      # Data Loop B: how many expected future events this person has weighed in on.
      @assumption_counts = ForecastAssumption.for_user(current_user).group(:status).count
      # Data Loop D/E: the learned forecast corrections, honestly reported — "none yet" when there
      # isn't enough evidence, never a fabricated number (Finance::ForecastPatterns.summarize).
      @learned_patterns = ForecastPatterns.summary(current_user)
    end

    # Data Loop D/E feedback withdrawal: "this learned adjustment doesn't look right, stop applying
    # it." Immediately revokes the active knowledge; a later sweep can only re-promote it from fresh
    # evidence (Finance::ForecastPatterns#promote_pair! never reuses revoked evidence).
    def reject_pattern
      scenario = ActiveModel::Type::Boolean.new.cast(params[:scenario])
      ForecastPatterns.reject!(current_user, scenario: scenario)
      audit!("update", ["ForecastPattern", scenario ? "scenario" : "baseline"], {}, {},
        summary: "Learned forecast adjustment rejected (#{scenario ? "scenario" : "baseline"})")
      redirect_to finance_forecast_performance_path, notice: t("billie.finance.ui.forecast_pattern_rejected")
    end
  end
end
