module ClientApi
  module V1
    class TagRulesController < BaseController
      include StandingTagRuleActions

      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { request.remote_ip },
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
    end
  end
end
