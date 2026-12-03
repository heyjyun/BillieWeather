module ClientApi
  module V1
    # "Does this prediction look right?" — for the apps. See Finance::ReceivablePredictionFeedback.
    class ReceivablePredictionFeedbacksController < BaseController
      before_action { head :not_found unless Finance::Receivables.enabled? }
      before_action :authenticate_client!
      rate_limit to: 30, within: 1.minute, by: -> { current_user.id }, with: -> { head :too_many_requests }
      rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }

      def create
        snapshot = Finance::ReceivablePredictionSnapshot.for_user(current_user).find(params[:prediction_snapshot_id])
        feedback = Finance::ReceivablePredictionFeedback.new(verdict: params[:verdict], reasons: Array(params[:reasons]), note: params[:note],
          user: current_user, invoice: snapshot.invoice, prediction_snapshot: snapshot)
        if feedback.save
          render json: {id: feedback.id}, status: :created
        else
          render json: {error: "invalid", details: feedback.errors.full_messages}, status: :unprocessable_entity
        end
      end
    end
  end
end
