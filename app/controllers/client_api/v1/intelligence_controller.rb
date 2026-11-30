module ClientApi
  module V1
    class IntelligenceController < BaseController
      before_action :authenticate_client!

      def show
        return head :not_found unless Rails.env.development? && current_user.developer?
        render json: Finance::IntelligenceMetrics.report(current_user)
      end
    end
  end
end
