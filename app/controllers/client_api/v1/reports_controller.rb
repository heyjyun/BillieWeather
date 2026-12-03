module ClientApi
  module V1
    # Reports 2.0 desktop API (config/routes/reports_studio.rb; docs/architecture/reports-2.md): sync of saved
    # report definitions and personal templates, Level 2 report resolution, commentary and learning signals.
    # Behind Finance::Reports::Studio (404 while off). Every action requires a live app session.
    #
    # Status: authentication only. The actions answer 501 "not_implemented" until the Reports 2.0 sync/AI
    # workstream lands them; the desktop app treats that like "server feature unavailable" and keeps working
    # locally. Nothing here reads or writes data yet.
    class ReportsController < BaseController
      before_action :authenticate_client!

      def sync_index = not_implemented
      def sync_push = not_implemented
      def resolve = not_implemented
      def commentary = not_implemented
      def signals = not_implemented

      private

      def not_implemented
        render json: {error: "not_implemented"}, status: :not_implemented
      end
    end
  end
end
