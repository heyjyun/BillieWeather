module ClientApi
  module V1
    # Desktop/native mirror of Finance::InsightLearningController — see Finance::LearningCenter.
    class InsightLearningController < BaseController
      before_action :authenticate_client!
      rate_limit to: 30, within: 1.minute, by: -> { current_user.id }, only: [:reject_candidate]

      def show
        render json: Finance::LearningCenter.overview(current_user)
      end

      def reject_candidate
        match_key = params[:match_key].to_s
        return render json: {error: "match_key_required"}, status: :unprocessable_entity if match_key.blank?
        Finance::LearningCenter.reject_candidate(current_user, match_key)
        render json: Finance::LearningCenter.overview(current_user)
      end
    end
  end
end
