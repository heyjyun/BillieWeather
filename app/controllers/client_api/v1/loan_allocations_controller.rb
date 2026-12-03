module ClientApi
  module V1
    class LoanAllocationsController < BaseController
      before_action :authenticate_client!
      rate_limit to: 45, within: 1.minute, by: -> { request.remote_ip }, with: -> { head :too_many_requests }
      rescue_from Finance::Financing::DeviceAllocations::Changed, with: -> { head :conflict }
      rescue_from Finance::Financing::DeviceAllocations::Invalid, Finance::Financing::RepaymentRecorder::Invalid,
        ActiveRecord::RecordInvalid, with: -> { head :unprocessable_entity }
      rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }

      def show
        render json: allocations.page
      end

      def create
        render json: allocations.apply!(params)
      end

      private

      def allocations = Finance::Financing::DeviceAllocations.new(current_user)
    end
  end
end
