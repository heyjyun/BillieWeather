module ClientApi
  module V1
    # Review queue for Finance::Receivables::Reconciler's suggested payment matches, for the apps.
    class ReceivableMatchCandidatesController < BaseController
      before_action { head :not_found unless Finance::Receivables.enabled? }
      before_action :authenticate_client!
      before_action :load_candidate
      rate_limit to: 30, within: 1.minute, by: -> { current_user.id }, with: -> { head :too_many_requests }
      rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }
      rescue_from Finance::ReceivableMatchCandidate::InvalidOperation, Finance::ReceivableInvoice::InvalidOperation do |error|
        render json: {error: error.message}, status: :unprocessable_entity
      end

      def confirm
        payment = @candidate.confirm!(decided_by: current_user)
        render json: {status: @candidate.status, payment_id: payment.id}
      rescue ActiveRecord::RecordInvalid, ActiveRecord::RecordNotUnique
        # The ledger transaction is no longer usable (trashed, excluded, re-categorised, amount edited, or
        # already linked to another payment since the suggestion was made).
        render json: {error: "invalid_transaction"}, status: :unprocessable_entity
      end

      def reject
        @candidate.reject!(decided_by: current_user)
        render json: {status: @candidate.status}
      end

      def defer
        @candidate.defer!
        render json: {status: @candidate.status}
      end

      def reverse
        @candidate.reverse!(decided_by: current_user)
        render json: {status: @candidate.status}
      end

      private

      def load_candidate
        @candidate = Finance::ReceivableMatchCandidate.for_user(current_user).find(params[:id])
      end
    end
  end
end
