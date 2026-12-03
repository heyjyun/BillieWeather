module Finance
  # "Does this prediction look right?" — a person's verdict on one prediction snapshot
  # (Finance::ReceivablePredictionFeedback). Subjective and immutable: a changed mind is a new row.
  class ReceivablePredictionFeedbacksController < BaseController
    before_action { head :not_found unless Receivables.enabled? }

    def create
      snapshot = ReceivablePredictionSnapshot.for_user(current_user).find(params[:prediction_snapshot_id])
      feedback = ReceivablePredictionFeedback.new(feedback_params.merge(user: current_user, invoice: snapshot.invoice, prediction_snapshot: snapshot))
      if feedback.save
        audit!("create", feedback, {}, audit_values(feedback, %w[verdict reasons note]), summary: snapshot.invoice.display_name)
        redirect_to finance_receivables_path, notice: t("billie.receivables.flash.feedback_submitted")
      else
        redirect_to finance_receivables_path, alert: t("billie.receivables.errors.generic")
      end
    end

    private

    def feedback_params
      params.require(:receivable_prediction_feedback).permit(:verdict, :note, reasons: []).to_h.transform_values(&:presence).compact
    end
  end
end
