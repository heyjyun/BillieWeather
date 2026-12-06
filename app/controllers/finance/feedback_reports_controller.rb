module Finance
  # Website side of the Universal Feedback System (FeedbackEndpoints). Session-authenticated and CSRF-protected.
  class FeedbackReportsController < ApplicationController
    include FeedbackEndpoints

    before_action :authenticate_user!
    rate_limit to: 20, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: %i[create withdraw destroy], scope: "feedback/write",
      with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
    rate_limit to: 60, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: %i[preview index], scope: "feedback/read",
      with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

    private

    def feedback_user = current_user
    def feedback_client = "web"
  end
end
