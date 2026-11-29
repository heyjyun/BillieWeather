module ClientApi
  module V1
    class FxController < BaseController
      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { head :too_many_requests }

      def show
        render json: Finance::Fx::Preferences.new(current_user).status
      end

    end
  end
end
