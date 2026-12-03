module Admin
  # Support Admin › AI Insight Metrics (owner's spec §13): internal-only observability for the
  # Financial Intelligence Center. Administrators only (Admin::BaseController: 404 for everyone
  # else). Aggregates and counts only, same convention as Admin::CommandIntelligenceController —
  # never raw insight content, never a person's own text. Every view is written to the Rails log as
  # an access audit line.
  class InsightMetricsController < BaseController
    WINDOWS = {"1" => 1, "7" => 7, "30" => 30, "90" => 90}.freeze

    def index
      @days = WINDOWS.fetch(params[:days].to_s, 30)
      @summary = Finance::InsightMetrics.summary(from: @days.days.ago)
      audit("viewed", days: @days)
    end

    private

    def audit(action, **data)
      Rails.logger.info("[admin_audit] insight_metrics #{action} by user #{current_user.id} #{data.to_json}")
    end
  end
end
