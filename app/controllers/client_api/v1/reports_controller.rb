module ClientApi
  module V1
    # Reports 2.0 desktop API (config/routes/reports_studio.rb; docs/architecture/reports-2.md), behind
    # Finance::Reports::Studio (404 while off). Bearer-token auth on every action:
    #   GET  /api/client/v1/reports/sync?since=   saved definitions + personal templates changed since
    #   POST /api/client/v1/reports/sync          push changes; stale revisions come back as conflicts
    #   POST resolve / commentary / signals        same as the website (Finance::Reports::AiEndpoints)
    class ReportsController < BaseController
      include Finance::Reports::AiEndpoints

      before_action :authenticate_client!

      def sync_index
        since = params[:since].present? ? Time.iso8601(params[:since].to_s) : nil
        render json: Finance::Reports::Sync.new(current_user).pull(since: since)
      rescue ArgumentError
        render json: {error: "invalid"}, status: :unprocessable_entity
      end

      def sync_push
        render json: Finance::Reports::Sync.new(current_user).push(reports_body["changes"])
      rescue ArgumentError
        render json: {error: "invalid"}, status: :unprocessable_entity
      end

      private

      def reports_user = current_user
      def reports_platform = %w[macos windows ios android].include?(request.headers["X-Billie-Platform"].to_s) ? request.headers["X-Billie-Platform"].to_s : "macos"
    end
  end
end
