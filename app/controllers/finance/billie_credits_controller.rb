module Finance
  # Plan & Credits (web JSON): the signed-in owner's own wallet only. There is no user parameter, so
  # one account can never read another's credits. Reward claims are created by the feedback intake
  # through BillieCredits::RewardClaims, never by a client-supplied amount.
  class BillieCreditsController < BaseController
    include BillieCreditsResponses

    before_action :require_billie_credits
    after_action { response.headers["Cache-Control"] = "no-store, private" }

    def summary = render(json: credits_owner_json(current_user, :summary))

    def grants = render(json: credits_owner_json(current_user, :grants))

    def entries = render(json: credits_owner_json(current_user, :entries))

    def rewards = render(json: credits_owner_json(current_user, :rewards))

    def reservations = render(json: credits_owner_json(current_user, :reservations))
  end
end
