module ClientApi
  module V1
    # Routes exist only in Development. Only an operator-granted developer identity
    # can manage its own records. No action ever returns the stored secret.
    class CredentialRegistryController < BaseController
      before_action :authenticate_client!
      before_action do
        head :not_found unless Rails.env.development? && current_user.developer? && (request.ssl? || request.local?)
      end
      rate_limit to: 30, within: 1.minute, by: -> { current_user.id }
      rescue_from Ai::Error, ActiveRecord::RecordInvalid, ArgumentError do
        render json: {error: "configuration_refused"}, status: :unprocessable_entity
      end
      rescue_from ActiveRecord::RecordNotFound do
        head :not_found
      end

      def show
        render json: {systems: Ai::LayerConfig.systems.map { |row|
          row.merge(metrics: Ai::LayerMetrics.for(current_user, row.fetch("tier")))
        }, live_enabled: Ai::CredentialRegistry.live_enabled?}
      end

      def assign
        return head :payload_too_large if request.raw_post.bytesize > 8.kilobytes
        settings = params.permit(:model, :family, :enabled, :project, :secret, :requests_per_minute, *Ai::LayerConfig::LIMITS).to_h
        Ai::LayerConfig.update(params[:tier], settings)
        show
      end

      def destroy
        Ai::LayerConfig.remove(params[:id])
        show
      end
    end
  end
end
