module ClientApi
  module V1
    # App side of the Universal Feedback System (FeedbackEndpoints): the same contract with a bearer token.
    class FeedbackReportsController < BaseController
      include FeedbackEndpoints

      before_action :authenticate_client!
      rate_limit to: 20, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: %i[create withdraw destroy], scope: "client_feedback/write",
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
      rate_limit to: 60, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: %i[preview index], scope: "client_feedback/read",
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      private

      def feedback_user = current_user
      def feedback_client = "desktop"
    end
  end
end
