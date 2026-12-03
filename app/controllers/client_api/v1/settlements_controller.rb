module ClientApi
  module V1
    class SettlementsController < BaseController
      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { request.remote_ip }, with: -> { head :too_many_requests }
      rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }
      rescue_from Finance::Settlements::DeviceReview::Stale, with: -> { head :conflict }
      rescue_from Finance::Settlements::DeviceReview::Invalid, Finance::Settlements::Recorder::Error,
        ActiveRecord::RecordInvalid, ArgumentError, with: -> { head :unprocessable_entity }

      def show
        render json: review.page(before: params[:before], after: params[:after])
      end

      def create
        review.apply!(params)
        render json: review.page
      end

      private

      def review = Finance::Settlements::DeviceReview.new(current_user)
    end
  end
end
