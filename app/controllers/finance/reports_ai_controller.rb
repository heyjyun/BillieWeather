module Finance
  # Reports 2.0 natural language on the web (config/routes/reports_studio.rb, behind Finance::Reports::Studio):
  #   POST /app/reports/resolve     Level 2/3 (the client already tried Level 0/1 deterministically)
  #   POST /app/reports/commentary  optional AI commentary on a finished result (aggregates only)
  #   POST /app/reports/signals     learning signals (implicit vs explicit), and explicit approvals
  # JSON, CSRF-protected (application default), owner-scoped. AI unavailable → a clean outcome, never a 500.
  class ReportsAiController < BaseController
    include Finance::Reports::AiEndpoints

    private

    def reports_user = current_user
    def reports_platform = "web"
  end
end
