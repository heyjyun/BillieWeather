require_relative "../billie_database_target"
require_relative "../billie_runtime_settings"

namespace :billie do
  namespace :release do
    desc "Verify the release database and schema using the runtime role"
    task check: :environment do
      abort "Use RAILS_ENV=production for release startup" unless Rails.env.production?
      # A local rehearsal has no public address; its database rules are checked below.
      unless ENV["BILLIE_DB_ENV"] == "local" && ENV["RENDER"] != "true"
        BillieRuntimeSettings.verify!(credentials_key: Rails.application.credentials.secret_key_base.present?)
      end
      target = BillieDatabaseTarget.release_url!(ENV.fetch("DATABASE_URL"), migration: false)
      ActiveRecord::Base.with_connection do |connection|
        BillieDatabaseTarget.verify!(connection, target, migration: false)
        ActiveRecord::Migration.check_all_pending!
        verify_shared_state!(connection) if ENV["BILLIE_SHARED_STATE"] == "postgresql"
      end
      puts "Rails database target and migration history verified."
    end

    desc "Apply Rails migrations to the explicitly approved direct database target"
    task :migrate do
      abort "Use RAILS_ENV=production for release migrations" unless Rails.env.production?
      # BILLIE_RELEASE_APPROVAL is an optional audit label, not a gate (docs/operations/AUTHORIZED_OPERATIONS.md).
      ENV["BILLIE_RELEASE_APPROVAL"] = "auto" if ENV["BILLIE_RELEASE_APPROVAL"].to_s.strip.empty?
      url = ENV.fetch("DATABASE_URL_UNPOOLED") { abort "A direct migration URL is required" }
      target = BillieDatabaseTarget.release_url!(url, migration: true)
      ENV["DATABASE_URL"] = url
      Rake::Task["environment"].invoke
      ActiveRecord::Base.with_connection do |connection|
        BillieDatabaseTarget.verify!(connection, target, migration: true)
        # The release must target an existing application database, with its historical
        # migration state. Never initialize an empty production DB from a schema dump.
        abort "Missing Rails migration history" unless connection.table_exists?(:schema_migrations)
        pool = ActiveRecord::Base.connection_pool
        pool.migration_context.migrate
        pool.schema_cache.clear!
      end
    end
  end
end

# Shared cache/rate limits and live-update messages in PostgreSQL: the runtime role must be able to use the table
# and to LISTEN on the direct (non-pooler) endpoint. Names the failed condition, never a value.
def verify_shared_state!(connection)
  missing = %w[SELECT INSERT UPDATE DELETE].reject do |privilege|
    connection.select_value(ActiveRecord::Base.sanitize_sql_array(["SELECT has_table_privilege(current_user, 'public.billie_cache_entries', ?)", privilege]))
  end
  abort "Shared state: the runtime role lacks #{missing.join(", ")} on billie_cache_entries" if missing.any?
  require "action_cable"
  require Rails.root.join("lib/action_cable/subscription_adapter/billie_postgresql").to_s
  listener = PG.connect(ActionCable::SubscriptionAdapter::BilliePostgresql.listen_url)
  listener.exec("LISTEN billie_release_check")
  listener.exec("UNLISTEN *")
  puts "Shared state verified: cache table privileges and a direct LISTEN session."
rescue PG::Error => error
  abort "Shared state: the live-update listener cannot open a direct session (#{error.class})"
ensure
  listener&.close unless listener.nil? || listener.finished?
end

task :protect_production_database do
  abort "Use the approved release migration task for production schema changes" if Rails.env.production?
end

%w[db:version db:migrate:status db:abort_if_pending_migrations].tap do |read_only|
  Rake::Task.tasks.each do |task|
    if task.name.start_with?("db:") && !read_only.include?(task.name)
      task.prerequisites.unshift("protect_production_database")
    end
  end
end
