module Finance
  # Lightweight forecast feedback (docs/architecture/cash-flow-forecast-2.md §Data Loop A): "does this
  # forecast match your expectations?" One mutable row per snapshot per person — create upserts,
  # update changes a mind, destroy withdraws. This is a subjective satisfaction signal, never treated
  # as proof the forecast was right or wrong (see Finance::ForecastOutcome for that).
  class ForecastFeedbacksController < BaseController
    FIELDS = %w[rating reasons explanation].freeze

    before_action :load_snapshot, only: [:create]
    before_action :load_feedback, only: [:update, :destroy]

    def create
      @feedback = ForecastFeedback.for_user(current_user).find_or_initialize_by(forecast_snapshot_id: @snapshot.id)
      before = @feedback.persisted? ? audit_values(@feedback, FIELDS) : {}
      @feedback.assign_attributes(feedback_params.merge(withdrawn_at: nil))
      @feedback.reasons = [] if @feedback.rating == "looks_right"
      if @feedback.save
        audit!(@feedback.previously_new_record? ? "create" : "update", @feedback, before, audit_values(@feedback, FIELDS),
          summary: "Forecast feedback: #{@feedback.rating}")
        redirect_to finance_forecast_path, notice: t("billie.finance.ui.forecast_feedback_saved")
      else
        redirect_to finance_forecast_path, alert: @feedback.errors.full_messages.to_sentence
      end
    end

    def update
      before = audit_values(@feedback, FIELDS)
      @feedback.assign_attributes(feedback_params)
      @feedback.reasons = [] if @feedback.rating == "looks_right"
      if @feedback.save
        audit!("update", @feedback, before, audit_values(@feedback, FIELDS), summary: "Forecast feedback: #{@feedback.rating}")
        redirect_to finance_forecast_path, notice: t("billie.finance.ui.forecast_feedback_saved")
      else
        redirect_to finance_forecast_path, alert: @feedback.errors.full_messages.to_sentence
      end
    end

    def destroy
      before = audit_values(@feedback, FIELDS)
      @feedback.withdraw!
      audit!("update", @feedback, before, audit_values(@feedback, FIELDS), summary: "Forecast feedback withdrawn")
      redirect_to finance_forecast_path, notice: t("billie.finance.ui.forecast_feedback_withdrawn")
    end

    private

    def load_snapshot
      @snapshot = ForecastSnapshot.for_user(current_user).find(params[:forecast_snapshot_id])
    end

    def load_feedback
      @feedback = ForecastFeedback.for_user(current_user).find(params[:id])
    end

    def feedback_params
      params.require(:forecast_feedback).permit(:rating, :explanation, reasons: []).to_h.transform_values(&:presence).compact
    end
  end
end
