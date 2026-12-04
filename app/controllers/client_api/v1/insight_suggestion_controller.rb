module ClientApi
  module V1
    # AI Insight 2.0 §7: Desktop's personalized Ask Billie placeholder suggestion. Same deterministic,
    # cached, per-user Finance::InsightSuggestion the Web AI Insight page uses (Finance::InsightsController)
    # — one service, not a second implementation.
    class InsightSuggestionController < BaseController
      before_action :authenticate_client!
      rate_limit to: 20, within: 1.minute, by: -> { current_user.id }, only: :show

      def show
        render json: {suggestion: Finance::InsightSuggestion.for(current_user)}
      end
    end
  end
end
