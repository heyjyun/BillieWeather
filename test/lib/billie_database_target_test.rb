require "test_helper"
require Rails.root.join("lib/billie_database_target").to_s

class BillieDatabaseTargetTest < ActiveSupport::TestCase
  ENDPOINT = "ep-synthetic.us-east-2.aws.neon.tech"
  DIRECT = "postgresql://release@#{ENDPOINT}/finance?sslmode=verify-full"
  POOLED = DIRECT.sub("ep-synthetic.", "ep-synthetic-pooler.")

  test "local commands refuse Neon URLs and libpq routing overrides" do
    with_database_env("DATABASE_URL" => DIRECT) do
      assert_raises(RuntimeError) { BillieDatabaseTarget.local!("development") }
    end
    with_database_env("DATABASE_URL" => "postgresql://localhost/finance_test", "PGHOSTADDR" => "192.0.2.4") do
      assert_raises(RuntimeError) { BillieDatabaseTarget.local!("test") }
    end
  end

  DEV_HOST = "ep-devsynthetic.us-east-2.aws.neon.tech"
  DEV_DIRECT = "postgresql://dev@#{DEV_HOST}/neondb?sslmode=verify-full"
  DEV_POOLED = DEV_DIRECT.sub("ep-devsynthetic.", "ep-devsynthetic-pooler.")
  PROD_HOST = "#{BillieDatabaseTarget::PRODUCTION_ENDPOINTS.first}.c-8.us-east-2.aws.neon.tech"

  test "development may use the pinned Neon development branch, pooled and direct" do
    with_development_target("DATABASE_URL" => DEV_POOLED, "DATABASE_URL_UNPOOLED" => DEV_DIRECT) do
      assert_equal({"environment" => "development", "target_id" => "synthetic_dev_target"}, BillieDatabaseTarget.local!("development"))
    end
  end

  test "development refuses a different host, a weaker sslmode or another database" do
    [DEV_POOLED.sub("ep-devsynthetic", "ep-other"), DEV_POOLED.sub("verify-full", "require"),
      DEV_POOLED.sub("/neondb", "/other")].each do |url|
      with_development_target("DATABASE_URL" => url) do
        error = assert_raises(RuntimeError) { BillieDatabaseTarget.local!("development") }
        assert_match "does not match the approved development target", error.message
      end
    end
    with_development_target("DATABASE_URL" => DEV_POOLED, "BILLIE_DB_HOST" => DEV_HOST.sub("ep-devsynthetic", "ep-devsynthetic-pooler")) do
      assert_raises(RuntimeError) { BillieDatabaseTarget.local!("development") }
    end
  end

  test "development and tests refuse the production endpoint whatever else is set" do
    prod = "postgresql://owner@#{PROD_HOST}/neondb?sslmode=verify-full"
    [{"DATABASE_URL" => prod}, {"DATABASE_URL" => prod.sub(".c-8", "-pooler.c-8")},
      {"DATABASE_URL" => DEV_POOLED, "DATABASE_URL_UNPOOLED" => prod},
      {"DATABASE_URL" => prod.sub(PROD_HOST, "localhost/x_development?host=#{PROD_HOST}").sub("/neondb?sslmode=verify-full", "")},
      {"BILLIE_DB_HOST" => PROD_HOST, "DATABASE_URL" => prod},
      {"DATABASE_URL" => DEV_POOLED, "BILLIE_PRODUCTION_DB_ENDPOINTS" => "ep-devsynthetic"}].each do |overrides|
      with_development_target(overrides) do
        %w[development test].each do |environment|
          error = assert_raises(RuntimeError) { BillieDatabaseTarget.local!(environment) }
          assert_match(/production database|non-local|development target|Invalid/, error.message)
        end
      end
    end
  end

  test "tests never accept the development branch" do
    with_development_target("DATABASE_URL" => DEV_POOLED) do
      assert_raises(RuntimeError) { BillieDatabaseTarget.local!("test") }
    end
  end

  test "a development connection must find the development marker" do
    config = ActiveRecord::Base.connection_db_config.configuration_hash
    params = {dbname: config[:database], host: config[:host], port: config[:port], user: config[:username] || config[:user], password: config[:password]}.compact
    ActiveRecord::Base.with_connection do |connection|
      connection.execute("CREATE SCHEMA billie_release")
      connection.execute("CREATE TABLE billie_release.target (singleton boolean, target_id text, environment text)")
      connection.execute("INSERT INTO billie_release.target VALUES (true, 'synthetic_dev_target', 'development')")
      connection.commit_db_transaction
      begin
        with_development_target do
          raw = PG.connect(**params)
          assert_nothing_raised { BillieDatabaseTarget.verify_development_connection!(raw) }
          raw.exec("UPDATE billie_release.target SET environment = 'production'")
          error = assert_raises(RuntimeError) { BillieDatabaseTarget.verify_development_connection!(raw) }
          assert_match "did not confirm the approved development database", error.message
          assert raw.finished?
          raw = PG.connect(**params)
          raw.exec("DROP SCHEMA billie_release CASCADE")
          assert_raises(RuntimeError) { BillieDatabaseTarget.verify_development_connection!(raw) }
        end
      ensure
        connection.execute("DROP SCHEMA IF EXISTS billie_release CASCADE")
        connection.begin_db_transaction
      end
    end
  end

  test "runtime may use the approved pooler while migrations require the direct host" do
    with_release_target do
      assert_equal ENDPOINT, BillieDatabaseTarget.release_url!(DIRECT, migration: true).fetch("host")
      assert_includes BillieDatabaseTarget.release_url!(POOLED, migration: false).fetch("host"), "-pooler."
      assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(POOLED, migration: true) }
    end
  end

  test "Cloud Run learning workers require their own environment, runtime role and approved target" do
    url = DEV_POOLED.sub("dev@", "billie_rails_runtime@")
    with_development_target("DATABASE_URL" => url, "CLOUD_RUN_JOB" => "billie-dev-learning", "K_SERVICE" => nil) do
      assert_equal DEV_HOST.sub(".", "-pooler."), BillieDatabaseTarget.release_url!(url, migration: false).fetch("host")
      assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(url, migration: true) }
      assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(url.sub("ep-devsynthetic", "ep-other"), migration: false) }
      assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(DEV_POOLED, migration: false) }
      with_database_env("CLOUD_RUN_JOB" => "billie-prod-learning") do
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(url, migration: false) }
      end
      with_database_env("CLOUD_RUN_JOB" => nil, "K_SERVICE" => "billie-dev-learning") do
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(url, migration: false) }
      end
    end

    with_release_target do
      with_database_env("BILLIE_DB_ENV" => "production", "CLOUD_RUN_JOB" => "billie-prod-learning", "K_SERVICE" => nil) do
        runtime = POOLED.sub("release@", "billie_rails_runtime@")
        assert_equal "billie_rails_runtime", BillieDatabaseTarget.release_url!(runtime, migration: false).fetch("user")
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime.sub("verify-full", "require"), migration: false) }
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(POOLED, migration: false) }
      end
    end
  end

  test "the Production privacy-retention job runs only as the Production runtime role" do
    with_release_target do
      runtime = POOLED.sub("release@", "billie_rails_runtime@")
      with_database_env("BILLIE_DB_ENV" => "production", "CLOUD_RUN_JOB" => "billie-prod-privacy-retention", "K_SERVICE" => nil) do
        assert_equal "billie_rails_runtime", BillieDatabaseTarget.release_url!(runtime, migration: false).fetch("user")
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: true) }
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(POOLED, migration: false) }
      end
      with_database_env("BILLIE_DB_ENV" => "development", "CLOUD_RUN_JOB" => "billie-prod-privacy-retention", "K_SERVICE" => nil) do
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: false) }
      end
      with_database_env("BILLIE_DB_ENV" => "production", "CLOUD_RUN_JOB" => "billie-dev-privacy-retention", "K_SERVICE" => nil) do
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: false) }
      end
    end
  end

  test "the Production command-retention job runs only as the Production runtime role" do
    with_release_target do
      runtime = POOLED.sub("release@", "billie_rails_runtime@")
      with_database_env("BILLIE_DB_ENV" => "production", "CLOUD_RUN_JOB" => "billie-prod-command-retention", "K_SERVICE" => nil) do
        assert_equal "billie_rails_runtime", BillieDatabaseTarget.release_url!(runtime, migration: false).fetch("user")
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: true) }
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(POOLED, migration: false) }
      end
      with_database_env("BILLIE_DB_ENV" => "development", "CLOUD_RUN_JOB" => "billie-prod-command-retention", "K_SERVICE" => nil) do
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: false) }
      end
    end
  end

  test "the Production insight-outcomes job runs only as the Production runtime role" do
    with_release_target do
      runtime = POOLED.sub("release@", "billie_rails_runtime@")
      with_database_env("BILLIE_DB_ENV" => "production", "CLOUD_RUN_JOB" => "billie-prod-insight-outcomes", "K_SERVICE" => nil) do
        assert_equal "billie_rails_runtime", BillieDatabaseTarget.release_url!(runtime, migration: false).fetch("user")
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: true) }
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(POOLED, migration: false) }
      end
      with_database_env("BILLIE_DB_ENV" => "development", "CLOUD_RUN_JOB" => "billie-prod-insight-outcomes", "K_SERVICE" => nil) do
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: false) }
      end
    end
  end

  test "the Production receivables-sweep job runs only as the Production runtime role" do
    with_release_target do
      runtime = POOLED.sub("release@", "billie_rails_runtime@")
      with_database_env("BILLIE_DB_ENV" => "production", "CLOUD_RUN_JOB" => "billie-prod-receivables-sweep", "K_SERVICE" => nil) do
        assert_equal "billie_rails_runtime", BillieDatabaseTarget.release_url!(runtime, migration: false).fetch("user")
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: true) }
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(POOLED, migration: false) }
      end
      with_database_env("BILLIE_DB_ENV" => "development", "CLOUD_RUN_JOB" => "billie-prod-receivables-sweep", "K_SERVICE" => nil) do
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: false) }
      end
    end
  end

  test "the Production cash-flow-forecast learning sweep reuses the billie-prod-learning slot, not a new job name" do
    with_release_target do
      runtime = POOLED.sub("release@", "billie_rails_runtime@")
      with_database_env("BILLIE_DB_ENV" => "production", "CLOUD_RUN_JOB" => "billie-prod-learning", "K_SERVICE" => nil) do
        assert_equal "billie_rails_runtime", BillieDatabaseTarget.release_url!(runtime, migration: false).fetch("user")
      end
      # A job literally named billie-prod-forecast-learning was never added to the allowlist (the whole
      # point of ops/cloud-run/forecast_learning_job.py reusing billie-prod-learning instead) -- confirm
      # that guessable name is still refused, so a future typo in the Cloud Run job name fails closed.
      with_database_env("BILLIE_DB_ENV" => "production", "CLOUD_RUN_JOB" => "billie-prod-forecast-learning", "K_SERVICE" => nil) do
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(runtime, migration: false) }
      end
    end
  end

  test "release rejects a different branch, an unverified certificate or a connection override" do
    with_release_target do
      [DIRECT.sub("ep-synthetic", "ep-other"), DIRECT.sub("verify-full", "require"),
        DIRECT + "&hostaddr=192.0.2.4", DIRECT + "&options=-c%20billie.target_id%3Dsynthetic"].each do |url|
        assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(url, migration: true) }
      end
    end
  end

  test "a refused release target names what is wrong without printing values" do
    url = "postgresql://runtime@ep-synthetic-pooler.us-east-2.aws.neon.tech/finance?sslmode=require"
    with_database_env("BILLIE_DB_ENV" => nil, "BILLIE_DB_HOST" => nil, "BILLIE_DB_NAME" => nil, "BILLIE_DB_TARGET_ID" => nil) do
      error = assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(url, migration: false) }
      assert_match "does not match the approved database target", error.message
      ["BILLIE_DB_ENV must be", "BILLIE_DB_NAME is missing", "BILLIE_DB_TARGET_ID must be"].each { |text| assert_includes error.message, text }
      ["ep-synthetic", "finance", "runtime"].each { |value| refute_includes error.message, value }
    end
    with_release_target do
      error = assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(url, migration: false) }
      assert_includes error.message, "sslmode=verify-full"
      refute_includes error.message, "BILLIE_DB_NAME"
      error = assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(POOLED, migration: true) }
      assert_includes error.message, "the URL host must equal BILLIE_DB_HOST"
    end
  end

  test "release verifies a database-owned marker instead of a session setting" do
    ActiveRecord::Base.with_connection do |connection|
      connection.execute("CREATE SCHEMA billie_release")
      connection.execute("CREATE TABLE billie_release.target (singleton boolean, target_id text, environment text)")
      connection.execute("INSERT INTO billie_release.target VALUES (true, 'synthetic_target_51', 'staging')")
      target = {"dbname" => connection.select_value("SELECT current_database()"), "user" => connection.select_value("SELECT current_user")}
      with_release_target do
        assert_nothing_raised { BillieDatabaseTarget.verify!(connection, target, migration: true) }
        connection.execute("UPDATE billie_release.target SET target_id = 'wrong_target_51'")
        connection.execute("SET LOCAL billie.target_id = 'synthetic_target_51'")
        error = assert_raises(RuntimeError) { BillieDatabaseTarget.verify!(connection, target, migration: true) }
        assert_match "did not confirm the approved database target", error.message
      end
    end
  end

  LOCAL_SOCKET = "/Library/BillieWeather/production/run"
  LOCAL_URL = "postgresql://billie_rails_runtime@/billie_production?host=#{LOCAL_SOCKET}&port=5433"

  test "local-production accepts the Production cluster socket or loopback on the production port" do
    with_local_production do
      assert_equal "billie_production", BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false)["dbname"]
    end
    with_local_production("BILLIE_DB_HOST" => "127.0.0.1") do
      url = "postgresql://billie_rails_runtime@127.0.0.1:5433/billie_production"
      assert_equal "127.0.0.1", BillieDatabaseTarget.release_url!(url, migration: false)["host"]
    end
    with_local_production("BILLIE_PROD_PG_PORT" => "5544") do
      assert_nothing_raised { BillieDatabaseTarget.release_url!(LOCAL_URL.sub("5433", "5544"), migration: false) }
      assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false) }
    end
    with_local_production do
      migrator = LOCAL_URL.sub("billie_rails_runtime", "billie_migrator")
      assert_nothing_raised { BillieDatabaseTarget.release_url!(migrator, migration: true) }
    end
  end

  test "local-production refuses other environments, hosts, ports, roles and Cloud Run" do
    with_local_production do
      [LOCAL_URL.sub("5433", "5432"), LOCAL_URL.sub("&port=5433", ""), LOCAL_URL.sub("billie_rails_runtime", "billie_migrator"),
        LOCAL_URL.sub(LOCAL_SOCKET, "/tmp/other"), LOCAL_URL.sub("/billie_production", "/other"),
        "postgresql://billie_rails_runtime@#{ENDPOINT}:5433/billie_production?sslmode=verify-full"].each do |url|
        assert_raises(RuntimeError, url) { BillieDatabaseTarget.release_url!(url, migration: false) }
      end
    end
    {"BILLIE_DB_ENV" => "staging"}.then { |o| with_local_production(o) { assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false) } } }
    with_local_production("BILLIE_DB_ENV" => "local") { assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false) } }
    with_local_production("BILLIE_DB_HOST" => "ep-x.us-east-2.aws.neon.tech") { assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false) } }
    with_local_production("K_SERVICE" => "billie-prod-rails") do
      assert_match(/refused on Cloud Run/, assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false) }.message)
    end
    with_local_production("PGPORT" => "5432") { assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false) } }
    with_local_production("BILLIE_DB_TARGET_ID" => "short") { assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false) } }
  end

  test "the Neon Production target is unchanged by the local-production provider" do
    with_database_env("BILLIE_DB_ENV" => "production", "BILLIE_DB_PROVIDER" => nil, "BILLIE_DB_HOST" => ENDPOINT,
      "BILLIE_DB_NAME" => "finance", "BILLIE_DB_TARGET_ID" => "synthetic_target_51") do
      assert_nothing_raised { BillieDatabaseTarget.release_url!(POOLED, migration: false) }
      assert_raises(RuntimeError) { BillieDatabaseTarget.release_url!(LOCAL_URL, migration: false) }
    end
  end

  test "local-production verifies the database-owned production marker" do
    ActiveRecord::Base.with_connection do |connection|
      connection.execute("CREATE SCHEMA billie_release")
      connection.execute("CREATE TABLE billie_release.target (singleton boolean, target_id text, environment text)")
      connection.execute("INSERT INTO billie_release.target VALUES (true, 'synthetic_local_prod_1', 'production')")
      target = {"dbname" => connection.select_value("SELECT current_database()"), "user" => connection.select_value("SELECT current_user")}
      with_local_production("BILLIE_DB_TARGET_ID" => "synthetic_local_prod_1") do
        assert_nothing_raised { BillieDatabaseTarget.verify!(connection, target, migration: true) }
        connection.execute("UPDATE billie_release.target SET environment = 'staging'")
        assert_raises(RuntimeError) { BillieDatabaseTarget.verify!(connection, target, migration: true) }
        connection.execute("UPDATE billie_release.target SET environment = 'production', target_id = 'other_target_id_1'")
        assert_raises(RuntimeError) { BillieDatabaseTarget.verify!(connection, target, migration: true) }
      end
    end
  end

  test "development and tests refuse the production cluster port, however it is given" do
    [{"DATABASE_URL" => "postgresql://localhost:5433/finance_test"}, {"DATABASE_URL" => "postgresql://localhost/finance_test", "PGPORT" => "5433"},
      {"DATABASE_URL" => "postgresql://localhost/finance_test", "DATABASE_PORT" => "5433"},
      {"DATABASE_URL" => "postgresql://localhost:5544/finance_test", "BILLIE_PROD_PG_PORT" => "5544"}].each do |overrides|
      with_database_env({"BILLIE_DB_ENV" => nil, "PGPORT" => nil, "DATABASE_PORT" => nil, "BILLIE_PROD_PG_PORT" => nil}.merge(overrides)) do
        %w[development test].each do |environment|
          assert_raises(RuntimeError, overrides.inspect) { BillieDatabaseTarget.local!(environment) }
        end
      end
    end
    with_database_env("DATABASE_URL" => "postgresql://localhost:5432/finance_test", "BILLIE_DB_ENV" => nil, "PGPORT" => nil,
      "DATABASE_PORT" => nil, "BILLIE_PROD_PG_PORT" => nil) do
      assert_nil BillieDatabaseTarget.local!("test")
    end
  end

  private

  def with_local_production(overrides = {}, &block)
    with_database_env({"BILLIE_DB_ENV" => "production", "BILLIE_DB_PROVIDER" => "local-production", "BILLIE_DB_HOST" => LOCAL_SOCKET,
      "BILLIE_DB_NAME" => "billie_production", "BILLIE_DB_TARGET_ID" => "synthetic_local_prod_1", "BILLIE_PROD_PG_PORT" => nil,
      "PGPORT" => nil, "K_SERVICE" => nil, "CLOUD_RUN_JOB" => nil, "RENDER" => nil}.merge(overrides), &block)
  end

  def with_development_target(overrides = {}, &block)
    with_database_env({"BILLIE_DB_ENV" => "development", "BILLIE_DB_HOST" => DEV_HOST, "BILLIE_DB_NAME" => "neondb",
                       "BILLIE_DB_TARGET_ID" => "synthetic_dev_target", "DATABASE_URL" => nil, "DATABASE_URL_UNPOOLED" => nil,
                       "PRIMARY_DATABASE_URL" => nil, "BILLIE_PRODUCTION_DB_ENDPOINTS" => nil}.merge(overrides), &block)
  end

  def with_release_target(&block)
    with_database_env("BILLIE_DB_ENV" => "staging", "BILLIE_DB_HOST" => ENDPOINT, "BILLIE_DB_NAME" => "finance",
      "BILLIE_DB_TARGET_ID" => "synthetic_target_51", &block)
  end

  def with_database_env(overrides)
    previous = ENV.to_h
    ENV.update(overrides)
    yield
  ensure
    ENV.replace(previous)
  end
end
