module BillieCredits
  # Billie Credits feature flag. On in development and test; in production only when
  # BILLIE_FEATURE_BILLIE_CREDITS=1 (ops/production-features.json lists it as intentionally off until the
  # owner approves it). While off, every credits route 404s, the Settings section and the AI Insight entry
  # render nothing, and the services refuse writes.
  module Feature
    FLAG = "BILLIE_FEATURE_BILLIE_CREDITS"

    module_function

    def enabled? = local_environment? || ENV[FLAG] == "1"

    def local_environment? = Rails.env.local?

    def require!
      raise Errors::Disabled, "Billie Credits is not enabled" unless enabled?
    end
  end
end
