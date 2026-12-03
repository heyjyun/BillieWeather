require_relative "boot"

# Render knows the final service URL before boot; custom domains can override it.
if ENV["BASE_URL"].to_s.empty? && !ENV["RENDER_EXTERNAL_URL"].to_s.empty?
  ENV["BASE_URL"] = ENV["RENDER_EXTERNAL_URL"]
end

require "rails/all"

# Require the gems listed in Gemfile, including any gems
# you've limited to :test, :development, or :production.
Bundler.require(*Rails.groups)

require_relative "../lib/bullet_train_oauth_scaffolder_support"

module UntitledApplication
  class Application < Rails::Application
    # Initialize configuration defaults for originally generated Rails version.
    config.load_defaults 8.0

    # The signing key has its own name so that a release from before server-side sign-ins cannot pick it up
    # after a rollback (see lib/billie_runtime_settings.rb). SECRET_KEY_BASE is still read when it is unset.
    config.secret_key_base = ENV["BILLIE_SECRET_KEY_BASE"] unless ENV["BILLIE_SECRET_KEY_BASE"].to_s.empty?

    # Please, add to the `ignore` list any other `lib` subdirectories that do
    # not contain `.rb` files, or that should not be reloaded or eager loaded.
    # Common ones are `templates`, `generators`, or `middleware`, for example.
    config.autoload_lib(ignore: %w[assets tasks active_storage])

    # Configuration for the application, engines, and railties goes here.
    #
    # These settings can be overridden in specific environments using the files
    # in config/environments, which are processed later.
    #
    # config.time_zone = "Central Time (US & Canada)"
    # config.eager_load_paths << Rails.root.join("extras")

    # See `config/locales/locales.yml` for a list of available locales.
    config.i18n.load_path += Dir[Rails.root.join("config", "locales", "**", "*.{rb,yml}")]
    config.i18n.available_locales = YAML.safe_load_file("config/locales/locales.yml", aliases: true).with_indifferent_access.dig(:locales).keys.map(&:to_sym)
    config.i18n.default_locale = config.i18n.available_locales.first
    config.i18n.fallbacks = [:en]

    # Module route files loaded after config/routes.rb (each one calls routes.draw itself).
    config.paths["config/routes.rb"] << Rails.root.join("config/routes/finance_fixed_assets.rb").to_s
    config.paths["config/routes.rb"] << Rails.root.join("config/routes/finance_settlements.rb").to_s
    config.paths["config/routes.rb"] << Rails.root.join("config/routes/finance_loan_allocations.rb").to_s

    BulletTrain::Api.set_configuration(self)
  end
end
