module Finance
  # Data Loop B (docs/architecture/cash-flow-forecast-2.md): a person confirms, disputes, or
  # withdraws their opinion on one individually-expected future event behind a forecast snapshot.
  # Mutable, like Finance::ForecastFeedback — update changes a mind, destroy withdraws back to
  # "unconfirmed" (never deletes the row, so the audit trail survives).
  class ForecastAssumptionsController < BaseController
    FIELDS = %w[status dispute_reason].freeze

    before_action :load_assumption

    def update
      before = audit_values(@assumption, FIELDS)
      case confirmation_params[:status]
      when "confirmed"
        @assumption.confirm!
      when "disputed"
        @assumption.dispute!(confirmation_params[:dispute_reason])
      else
        return redirect_to finance_forecast_path, alert: t("billie.finance.ui.forecast_assumption_invalid")
      end
      audit!("update", @assumption, before, audit_values(@assumption, FIELDS), summary: "Forecast assumption #{@assumption.status}")
      redirect_to finance_forecast_path, notice: t("billie.finance.ui.forecast_assumption_saved")
    rescue ActiveRecord::RecordInvalid
      redirect_to finance_forecast_path, alert: @assumption.errors.full_messages.to_sentence
    end

    def destroy
      before = audit_values(@assumption, FIELDS)
      @assumption.withdraw!
      audit!("update", @assumption, before, audit_values(@assumption, FIELDS), summary: "Forecast assumption opinion withdrawn")
      redirect_to finance_forecast_path, notice: t("billie.finance.ui.forecast_assumption_withdrawn")
    end

    private

    def load_assumption
      @assumption = ForecastAssumption.for_user(current_user).find(params[:id])
    end

    def confirmation_params
      params.require(:forecast_assumption).permit(:status, :dispute_reason)
    end
  end
end
