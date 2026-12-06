module ClientApi
  module V1
    # Plan & Credits for the apps (bearer token): the token owner's own wallet only.
    class BillieCreditsController < BaseController
      include BillieCreditsResponses

      before_action :require_billie_credits
      before_action :authenticate_client!
      rate_limit to: 120, within: 1.minute, by: -> { current_user.id },
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def summary = render(json: credits_owner_json(current_user, :summary))

      def grants = render(json: credits_owner_json(current_user, :grants))

      def entries = render(json: credits_owner_json(current_user, :entries))

      def rewards = render(json: credits_owner_json(current_user, :rewards))

      def reservations = render(json: credits_owner_json(current_user, :reservations))
    end
  end
end
