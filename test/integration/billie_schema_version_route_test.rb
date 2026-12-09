require "test_helper"

# GET /up/schema (lib/billie_schema_version.rb): the schema this build expects, from its migration files, and it must
# equal what the test database has applied, or the local-first standby check could never succeed.
class BillieSchemaVersionRouteTest < ActionDispatch::IntegrationTest
  test "answers without signing in and without touching the database" do
    get "/up/schema"
    assert_response :success
    assert_equal "no-store", response.headers["Cache-Control"]
    body = JSON.parse(response.body)
    assert_equal BillieSchemaVersion.expected.stringify_keys, body["rails"]
    assert_equal %w[count digest max], body["rails"].keys.sort
  end

  test "the migration files equal the versions recorded in schema_migrations" do
    applied = ActiveRecord::Base.connection.select_values("SELECT version FROM schema_migrations").sort
    assert_equal applied, BillieSchemaVersion.versions
    assert_equal BillieSchemaVersion.summarize(applied)[:digest], BillieSchemaVersion.expected[:digest]
  end
end
