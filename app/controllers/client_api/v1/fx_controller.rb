module ClientApi
  module V1
    class FxController < BaseController
      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { head :too_many_requests }

      def show
        status = Finance::Fx::Preferences.new(current_user).status
        if params[:archive] == "1"
          # Only public rate sheets travel in this batch. The cursor contains no ledger data.
          recent = Finance::Fx::Store::Sheet.order(effective_on: :desc, synchronized_at: :desc, id: :desc).limit(32)
          ids = recent.pluck(:id)
          version = Digest::SHA256.hexdigest(ids.join)
          status[:archive_version] = version
          if version != params[:known]
            status[:archive] = Finance::Fx::Store::Sheet.where(id: ids).pluck(:payload, :synchronized_at)
              .map { |snapshot, stamp| {snapshot: snapshot, synchronized_at: stamp.iso8601(6)} }
          end
        end
        render json: status
      end

    end
  end
end
