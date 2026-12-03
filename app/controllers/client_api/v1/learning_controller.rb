module ClientApi
  module V1
    class LearningController < BaseController
      before_action :authenticate_client!
      before_action do
        head :not_found if !Rails.env.development? || !current_user.developer? || !(request.ssl? || request.local?)
      end
      before_action { head :payload_too_large if request.content_length.to_i > 8192 }
      rate_limit to: 90, within: 1.minute, by: -> { current_user.id }
      rescue_from Finance::LearningOrchestrator::Conflict do
        render json: {error: "learning_conflict"}, status: :conflict
      end
      rescue_from ArgumentError, ActiveRecord::RecordInvalid do
        render json: {error: "invalid_learning_request"}, status: :unprocessable_entity
      end
      rescue_from ActiveRecord::RecordNotFound do
        head :not_found
      end

      def show
        render json: service.report(scope)
      end

      def start
        run = service.claim(scope, source: "local", actor: current_user, request_id: params[:request_id], replay_of: params[:replay_of])
        render json: service.report(scope).merge(request_run_id: run.id, request_run_status: run.status)
      end

      def heartbeat
        service.heartbeat(scope, params[:run_id], current_user, params[:accounting])
        show
      end

      def complete
        input = params.require(:proposal)
        raise ArgumentError unless input.is_a?(ActionController::Parameters) && (input.keys - %w[action versions pattern]).empty?
        service.complete(scope, params[:run_id], source: "local", actor: current_user,
          proposal: input.permit(:action, :pattern, versions: []).to_h, accounting: params[:accounting])
        show
      end

      def cancel
        service.cancel(scope, params[:run_id], current_user)
        show
      end

      def configure
        service.configure(scope, params[:learning_interval_seconds], params[:cloud_fallback_enabled])
        show
      end

      def rollback
        service.rollback(scope, params[:version], current_user)
        show
      end

      private

      def scope = @scope ||= service.scope_for(current_user, params.fetch(:scope, "tenant"))
      def service = Finance::LearningOrchestrator
    end
  end
end
