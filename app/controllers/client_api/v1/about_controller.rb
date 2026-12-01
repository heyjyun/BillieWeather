module ClientApi
  module V1
    # The server half of the apps' About BillieWeather: which release and API contract this deployment runs,
    # so an app can show both and tell whether they are compatible. Signed-in only, so anonymous visitors cannot
    # read the deployed revision. Developer diagnostics appear only for developer accounts outside Production.
    class AboutController < BaseController
      before_action :authenticate_client!
      rate_limit to: 30, within: 1.minute, by: -> { current_user.id }

      def show
        body = BillieRelease.public_info
        body[:developer] = BillieRelease.developer_info if BillieRelease.developer_diagnostics?(current_user)
        render json: body
      end
    end
  end
end
