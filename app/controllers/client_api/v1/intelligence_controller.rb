module ClientApi
  module V1
    class IntelligenceController < BaseController
      before_action :authenticate_client!

      before_action { head :not_found unless Rails.env.development? && current_user.developer? && (request.ssl? || request.local?) }
      rate_limit to: 10, within: 1.minute, by: -> { current_user.id }, only: :evaluate

      def evaluate
        return head :unprocessable_entity unless params[:consent] == true && params[:dataset] == Finance::ForecastEvaluation::DATASET
        render json: Finance::ForecastEvaluation.run(current_user)
      rescue Ai::Error => error
        render json: {error: error.code}, status: :unprocessable_entity
      end

      def show
        render json: Finance::IntelligenceMetrics.report(current_user)
      end
    end
  end
end
