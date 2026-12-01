# frozen_string_literal: true

# The sentry gems are commented out in the Gemfile. Setting SENTRY_DSN without them used to raise
# NameError while booting, which would take the whole service down for a reporting setting.
# Without the gem the DSN is ignored and a warning (never the DSN itself) is logged.
if ENV["SENTRY_DSN"].present?
  if defined?(Sentry) && Sentry.respond_to?(:init)
    Sentry.init do |config|
      config.dsn = ENV["SENTRY_DSN"]
      config.breadcrumbs_logger = %i[active_support_logger http_logger]

      sanitizer = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)

      config.before_send = lambda do |event, _hint|
        sanitizer.filter(event.to_hash)
      end
    end
  else
    Rails.logger.warn("SENTRY_DSN is set but the sentry-ruby gem is not installed; error reporting stays off.")
  end
end
