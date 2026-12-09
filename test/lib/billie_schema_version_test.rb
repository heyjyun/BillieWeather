# Needs no database: bundle exec ruby -Itest test/lib/billie_schema_version_test.rb (also runs under bin/rails test).
require "minitest/autorun" unless defined?(Rails)
require "tmpdir"
require "fileutils"
require "pathname"
require "json"
require "digest"
require "rack/mock"
require_relative "../../lib/billie_schema_version"

class BillieSchemaVersionTest < Minitest::Test
  def tree(*names)
    Dir.mktmpdir do |dir|
      FileUtils.mkdir_p(File.join(dir, "db", "migrate"))
      names.each { |name| File.write(File.join(dir, "db", "migrate", name), "") }
      yield Pathname(dir)
    end
  end

  def test_versions_come_from_migration_file_names_only
    tree("20261206010000_create_feedback_tables.rb", "20261208160000_create_x.rb", "20261209000000_copy.active_storage.rb", "README.md", "bad_name.rb", ".keep") do |root|
      assert_equal %w[20261206010000 20261208160000 20261209000000], BillieSchemaVersion.versions(root)
    end
  end

  def test_summary_is_count_max_and_a_digest_the_python_side_can_reproduce
    expected = Digest::SHA256.hexdigest("20261206010000\n20261208160000")
    tree("20261208160000_b.rb", "20261206010000_a.rb") do |root|
      assert_equal({count: 2, max: "20261208160000", digest: expected}, BillieSchemaVersion.expected(root))
      # the same literal is pinned in ops/local-production/tests/test_schema_compat.py (Python computes it too)
      assert_equal "2de1f3a72be1c8f5adb9257395b7c4836d27d203f7c4dea16e080910b08c651f", expected
    end
  end

  def test_a_missing_directory_is_empty_not_an_error
    Dir.mktmpdir { |dir| assert_equal [], BillieSchemaVersion.versions(Pathname(dir)) }
  end

  def test_this_repository_expects_every_migration_file
    root = Pathname(File.expand_path("../..", __dir__))
    list = BillieSchemaVersion.versions(root)
    refute_empty list
    assert_equal list.size, list.uniq.size
    assert_equal Dir.children(root.join("db/migrate").to_s).count { |n| n.match?(BillieSchemaVersion::FILE) }, list.size
  end

  def test_endpoint_answers_get_with_json_and_refuses_writes
    status, headers, body = BillieSchemaVersion::Endpoint.call(Rack::MockRequest.env_for("/up/schema"))
    assert_equal 200, status
    assert_equal "no-store", headers["cache-control"]
    info = JSON.parse(body.join)
    assert_equal %w[count digest max], info["rails"].keys.sort
    refute_match(/postgres|password|@/, body.join)
    assert_equal 405, BillieSchemaVersion::Endpoint.call(Rack::MockRequest.env_for("/up/schema", method: "POST")).first
  end
end
