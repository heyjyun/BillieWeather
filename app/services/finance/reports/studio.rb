module Finance
  module Reports
    # Reports 2.0 Studio feature flag (docs/architecture/reports-2.md).
    #
    # On in development and test; in production only when BILLIE_FEATURE_REPORTS_STUDIO=1
    # (ops/production-features.json lists it as intentionally off until the owner approves it). While off,
    # every Reports Studio JSON route (config/routes/reports_studio.rb, web and client API) answers 404 and
    # /app/reports renders the existing ledger report exactly as before.
    module Studio
      FLAG = "BILLIE_FEATURE_REPORTS_STUDIO"

      module_function

      def enabled?
        Rails.env.local? || ENV[FLAG] == "1"
      end
    end
  end
end
