require "test_helper"
require Rails.root.join("lib/billie_runtime_settings").to_s

class BillieRuntimeSettingsTest < ActiveSupport::TestCase
  KEY = "k" * 64
  GOOD = {"BILLIE_SECRET_KEY_BASE" => KEY, "BASE_URL" => "https://finance.example", "REDIS_URL" => "redis://cache",
          "POSTMARK_API_TOKEN" => "synthetic", "MAIL_FROM" => "noreply@finance.example"}.freeze

  def errors(changes = {}) = BillieRuntimeSettings.review(GOOD.merge(changes))[:errors]
  def warnings(changes = {}) = BillieRuntimeSettings.review(GOOD.merge(changes))[:warnings]

  def with_env(changes)
    saved = changes.keys.to_h { |key| [key, ENV[key]] }
    changes.each { |key, value| ENV[key] = value }
    yield
  ensure
    saved.each { |key, value| ENV[key] = value }
  end

  test "a complete environment has nothing to report" do
    assert_equal({errors: [], warnings: []}, BillieRuntimeSettings.review(GOOD))
  end

  test "the rollback fence is reported open while an older release could read the same key" do
    assert_match(/rollback fence open/, warnings("SECRET_KEY_BASE" => KEY).join)
    assert_match(/rollback fence open/, warnings("BILLIE_SECRET_KEY_BASE" => nil, "SECRET_KEY_BASE" => KEY).join)
    # Another value may be exactly the key older releases signed with.
    assert_match(/rollback fence open/, warnings("SECRET_KEY_BASE" => "z" * 64).join)
    assert_empty errors("SECRET_KEY_BASE" => "z" * 64)
  end

  test "a key in the encrypted credentials opens the fence as well" do
    open = BillieRuntimeSettings.review(GOOD, credentials_key: true)
    assert_match(/encrypted credentials/, open[:warnings].join)
    assert_empty open[:errors]
    assert_includes Rails.root.join("lib/tasks/neon.rake").read, "credentials_key: Rails.application.credentials.secret_key_base.present?"
  end

  test "missing, short or build-only settings stop the server without printing values" do
    assert_match(/is missing/, errors("BILLIE_SECRET_KEY_BASE" => nil).join)
    assert_match(/at least 64/, errors("BILLIE_SECRET_KEY_BASE" => "private-value").join)
    assert_match(/builds only/, errors("SECRET_KEY_BASE_DUMMY" => "1").join)
    ["http://finance.example", "", "https://", "not a url"].each { |url| assert_match(/https/, errors("BASE_URL" => url).join) }
    assert_empty errors("BASE_URL" => "", "RENDER_EXTERNAL_URL" => "https://finance.onrender.com")
    assert_match(/GOOGLE_CLIENT_SECRET is missing/, errors("GOOGLE_CLIENT_ID" => "synthetic").join)
    assert_match(/MAIL_FROM is missing/, errors("MAIL_FROM" => " ").join)
    error = assert_raises(RuntimeError) { BillieRuntimeSettings.verify!(GOOD.merge("BILLIE_SECRET_KEY_BASE" => "private-value")) }
    assert_not_includes error.message, "private-value"
  end

  test "Cloud Run Production requires shared state in PostgreSQL or TLS Redis" do
    [{"CLOUD_RUN_JOB" => "billie-prod-learning"}, {"K_SERVICE" => "billie-prod-rails"}].each do |runtime|
      assert_match(/needs shared state/, errors(runtime).join)
      assert_match(/needs shared state/, errors(runtime.merge("REDIS_URL" => nil)).join)
      assert_empty errors(runtime.merge("REDIS_URL" => "rediss://cache.example"))
      assert_empty errors(runtime.merge("REDIS_URL" => nil, "BILLIE_SHARED_STATE" => "postgresql"))
    end
    assert_match(/must be postgresql/, errors("BILLIE_SHARED_STATE" => "memory").join)
    assert_empty errors("CLOUD_RUN_JOB" => "billie-dev-learning", "REDIS_URL" => nil)
  end

  test "production selects the PostgreSQL cache and live-update adapter only when asked" do
    production = Rails.root.join("config/environments/production.rb").read
    assert_match(/BILLIE_SHARED_STATE"\] == "postgresql"\n\s+require .*billie_postgres_cache_store.*\n\s+BilliePostgresCacheStore.new/, production)
    cable = ERB.new(Rails.root.join("config/cable.yml").read)
    with_env("BILLIE_SHARED_STATE" => "postgresql", "REDIS_URL" => nil) do
      assert_equal "billie_postgresql", YAML.safe_load(cable.result, aliases: true).dig("production", "adapter")
    end
  end

  test "degraded but safe settings only warn" do
    assert_match(/no shared state/, warnings("REDIS_URL" => nil).join)
    assert_empty warnings("REDIS_URL" => nil, "BILLIE_SHARED_STATE" => "postgresql").grep(/shared state/)
    assert_match(/no email delivery/, warnings("POSTMARK_API_TOKEN" => nil, "MAIL_FROM" => nil).join)
  end

  test "the application signs with BILLIE_SECRET_KEY_BASE when it is set" do
    assert_includes Rails.root.join("config/application.rb").read, 'config.secret_key_base = ENV["BILLIE_SECRET_KEY_BASE"]'
    blueprint = YAML.safe_load_file(Rails.root.join("render.yaml"))
    keys = blueprint.fetch("envVarGroups").flat_map { |group| group.fetch("envVars").map { |entry| entry["key"] } }
    assert_includes keys, BillieRuntimeSettings::KEY
    assert_not_includes keys, BillieRuntimeSettings::LEGACY_KEY
  end

  test "both blueprints leave production deploys to a person" do
    [Rails.root.join("render.yaml"), Rails.root.join("services/identity-api/render.yaml")].each do |path|
      web = YAML.safe_load_file(path).fetch("services").select { |service| service["type"] == "web" }
      assert_not_empty web, path.to_s
      web.each { |service| assert_equal "off", service["autoDeployTrigger"], "#{path}: #{service["name"]}" }
    end
  end
end
