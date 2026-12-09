require "test_helper"
require "erb"
require "yaml"
require Rails.root.join("lib/billie_database_pooling").to_s
require Rails.root.join("lib/billie_database_target").to_s

class BillieDatabasePoolingTest < ActiveSupport::TestCase
  POOLED_URL = "postgresql://release@ep-synthetic-pooler.us-east-2.aws.neon.tech/finance?sslmode=verify-full"
  PLAIN_URL = "postgresql://release@db.example.test/finance?sslmode=verify-full"

  test "unset variable keeps the Neon -pooler. host detection" do
    assert BillieDatabasePooling.pooled?(POOLED_URL, {})
    assert_not BillieDatabasePooling.pooled?(PLAIN_URL, {})
    assert_not BillieDatabasePooling.pooled?(PLAIN_URL.sub("db.example", "my-pooler-host.example"), {})
    assert BillieDatabasePooling.pooled?(POOLED_URL, {"BILLIE_DB_POOLED" => ""})
    assert BillieDatabasePooling.pooled?(POOLED_URL, {"BILLIE_DB_POOLED" => "  "})
  end

  test "local-production is a direct connection unless a pooler is forced" do
    local = {"BILLIE_DB_PROVIDER" => "local-production"}
    assert_not BillieDatabasePooling.pooled?("postgresql://billie_rails_runtime@/billie_production?host=/run&port=5433", local)
    assert_not BillieDatabasePooling.pooled?(nil, local)
    assert BillieDatabasePooling.pooled?(nil, local.merge("BILLIE_DB_POOLED" => "1"))
  end

  test "true values force pooled settings for any host" do
    %w[1 true TRUE yes on].each do |value|
      assert BillieDatabasePooling.pooled?(PLAIN_URL, {"BILLIE_DB_POOLED" => value}), value
      assert BillieDatabasePooling.pooled?(nil, {"BILLIE_DB_POOLED" => value}), value
    end
  end

  test "false values keep Rails defaults even for a -pooler. host" do
    %w[0 false False no off].each do |value|
      assert_not BillieDatabasePooling.pooled?(POOLED_URL, {"BILLIE_DB_POOLED" => value}), value
      assert_not BillieDatabasePooling.pooled?(PLAIN_URL, {"BILLIE_DB_POOLED" => value}), value
    end
  end

  test "nil URL is not pooled unless forced" do
    assert_not BillieDatabasePooling.pooled?(nil, {})
    assert BillieDatabasePooling.pooled?(nil, {"BILLIE_DB_POOLED" => "1"})
  end

  test "unknown values raise a clear error naming the variable but not the URL" do
    error = assert_raises(RuntimeError) { BillieDatabasePooling.pooled?(POOLED_URL, {"BILLIE_DB_POOLED" => "maybe"}) }
    assert_includes error.message, "BILLIE_DB_POOLED must be 1, true, 0 or false"
    assert_not_includes error.message, "neon.tech"
  end

  test "production database.yml renders the pooled keys from the helper" do
    {[POOLED_URL, nil] => true, [PLAIN_URL, nil] => false, [PLAIN_URL, "1"] => true,
     [POOLED_URL, "0"] => false, [POOLED_URL, "1"] => true}.each do |(url, flag), pooled|
      config = render_production(url, flag)
      assert_equal url, config["url"]
      if pooled
        assert_equal false, config["advisory_locks"], [url, flag].inspect
        assert_equal false, config["prepared_statements"], [url, flag].inspect
      else
        assert_not config.key?("advisory_locks"), [url, flag].inspect
        assert_not config.key?("prepared_statements"), [url, flag].inspect
      end
    end
  end

  private

  # release_url! (host pinning) is covered by BillieDatabaseTargetTest; stubbed so any host can be rendered.
  def render_production(url, flag)
    previous = ENV.to_h
    ENV.update("DATABASE_URL" => url, "BILLIE_DB_POOLED" => flag)
    # Stubbed rather than assigned, so the result does not depend on how earlier tests left Rails.env.
    Rails.stub(:env, ActiveSupport::EnvironmentInquirer.new("production")) do
      BillieDatabaseTarget.stub(:release_url!, nil) do
        YAML.safe_load(ERB.new(Rails.root.join("config/database.yml").read).result, aliases: true).fetch("production")
      end
    end
  ensure
    ENV.replace(previous)
  end
end
