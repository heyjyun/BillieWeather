# The test environment is used exclusively to run your application's
# test suite. You never need to work with it otherwise. Remember that
# your test database is "scratch space" for the test suite and is wiped
# and recreated between test runs. Don't rely on the data there!

Rails.application.configure do
  # Settings specified here will take precedence over those in config/application.rb.

  # While tests run files are not watched, reloading is not necessary.
  config.enable_reloading = false

  # Eager loading loads your entire application. When running a single test locally,
  # this is usually not necessary, and can slow down your test suite. However, it's
  # recommended that you enable it in continuous integration systems to ensure eager
  # loading is working properly before deploying your code.
  config.eager_load = ENV["CI"].present?

  # Configure public file server for tests with cache-control for performance.
  config.public_file_server.headers = { "cache-control" => "public, max-age=3600" }

  # Show full error reports.
  config.consider_all_requests_local = true
  config.cache_store = :null_store

  # Render exception templates for rescuable exceptions and raise for other exceptions.
  config.action_dispatch.show_exceptions = :rescuable

  # Disable request forgery protection in test environment.
  config.action_controller.allow_forgery_protection = false

  # Store uploaded files on the local file system in a temporary directory.
  config.active_storage.service = :test

  # Tell Action Mailer not to deliver emails to the real world.
  # The :test delivery method accumulates sent emails in the
  # ActionMailer::Base.deliveries array.
  config.action_mailer.delivery_method = :test

  # Set host to be used by links generated in mailer templates.
  config.action_mailer.default_url_options = { host: "example.com" }

  # Print deprecation notices to the stderr.
  config.active_support.deprecation = :stderr

  # Raises error for missing translations.
  # config.i18n.raise_on_missing_translations = true

  # Annotate rendered view with file names.
  # config.action_view.annotate_rendered_view_with_filenames = true

  # Raise error when a before_action's only/except options reference missing actions.
  config.action_controller.raise_on_missing_callback_actions = true

  # 🚫 DEFAULT BULLET TRAIN CONFIGURATION
  # This section represents the default settings for a Bullet Train application. Your own configuration should be
  # specified at the end of the file. Don't specify your application specific configuration in this section, even
  # if you want to change a default value specified here. Instead, simply re-specify the value in the section that
  # follows this section.

  # We only enable this for a specific test.
  config.action_view.annotate_rendered_view_with_filenames = ENV["ENABLE_VIEW_ANNOTATION"] || false

  if ENV["SPRING"]
    # We don't use Spring by default, but we use it in `test/bin/setup-super-scaffolding-system-test`.
    config.cache_classes = false
    config.action_view.cache_template_loading = true
  else
    # Turn false under Spring and add config.action_view.cache_template_loading = true
    config.cache_classes = true
  end

  # Use the same random port base as Capybara for system tests
  base_port = (ENV["CAPYBARA_BASE_PORT"] ||= rand(10000..60000).to_s).to_i
  config.action_mailer.default_url_options = {host: "localhost", port: base_port + ENV["TEST_ENV_NUMBER"].to_i}
  config.i18n.raise_on_missing_translations = true

  # TODO for some reason this doesn't seem to be doing anything.
  config.active_job.queue_adapter = :inline

  if defined?(Capybara::Lockstep)
    config.middleware.insert_before 0, Capybara::Lockstep::Middleware
  end

  # This header namespace will be used when sending webhook events.
  config.outgoing_webhooks[:webhook_headers_namespace] = "X-Webhook-Untitled-Application"

  # ✅ YOUR APPLICATION'S CONFIGURATION
  # If you need to customize your application's configuration, this is the place to do it. This helps avoid merge
  # conflicts in the future when Rails or Bullet Train update their own default settings.

  # `db:migrate`/`db:migrate:down`/`db:test:prepare` dump db/schema.rb into the working tree
  # unconditionally, even when DATABASE_HOST points at an isolated scratch cluster used for testing
  # (AGENTS.md's "temporary PostgreSQL clusters in a scratch directory") rather than the real local
  # test database. An explicit DATABASE_HOST is only ever set for such a one-off cluster here -- the
  # normal local Postgres connection in config/database.yml omits it -- so treat its presence as a
  # signal to suppress the dump. (Incident: 2026-12-02, see docs/progress/ACCOUNTS_REDESIGN.md --
  # a scratch-cluster migration run overwrote another session's uncommitted db/schema.rb this way.)
  # Running a true schema-affecting migration still requires ActiveRecord::MigrationContext against
  # the real database and its own `bin/rails db:migrate`, which dumps normally since no DATABASE_HOST
  # override is needed for it.
  config.active_record.dump_schema_after_migration = ENV["DATABASE_HOST"].to_s.empty?
end
