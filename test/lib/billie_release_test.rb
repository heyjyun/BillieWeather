require "test_helper"
require_relative "../support/billie_method_stub"

# About BillieWeather metadata (lib/billie_release.rb): read from the build, never invented, never secret.
class BillieReleaseTest < ActiveSupport::TestCase
  include BillieMethodStub

  test "the version is the product version every client ships" do
    assert_equal JSON.parse(File.read(Rails.root.join("clients/universal/package.json"))).fetch("version"), BillieRelease.version
  end

  test "the revision comes from the build, the host or the snapshot, and is otherwise unrecorded" do
    sha = "6812bd00b0f01bdcce4579ac263601fedacd2d02"
    Dir.mktmpdir do |dir|
      root = Pathname(dir)
      assert_equal "unrecorded", BillieRelease.revision({}, root)
      root.join("REVISION").write("#{sha}\n")
      assert_equal sha, BillieRelease.revision({}, root)
      assert_equal "abcdef1", BillieRelease.revision({"RENDER_GIT_COMMIT" => "abcdef1"}, root)
      assert_equal "1234567", BillieRelease.revision({"BILLIE_SOURCE_REVISION" => "1234567", "RENDER_GIT_COMMIT" => "abcdef1"}, root)
      root.join("REVISION").write("not a commit; rm -rf\n")
      assert_equal "unrecorded", BillieRelease.revision({"BILLIE_SOURCE_REVISION" => "<script>"}, root)
    end
  end

  test "public information names versions only" do
    info = BillieRelease.public_info
    assert_equal %i[version revision environment api_contract feature_catalog settings_registry], info.keys
    assert_equal "client/v1", info[:api_contract]
    assert_equal Finance::ModuleCatalog::SCHEMA.fetch("version"), info[:feature_catalog]
    refute_match(%r{https?://|postgres|@|/Users/}, info.to_json)
  end

  test "developer diagnostics are for developer accounts outside Production and carry no credential" do
    user = create(:onboarded_user)
    refute BillieRelease.developer_diagnostics?(user)
    developer = Struct.new(:developer?).new(true)
    assert BillieRelease.developer_diagnostics?(developer)
    stub_method(BillieRelease, :environment, -> { "production" }) { refute BillieRelease.developer_diagnostics?(developer) }
    info = BillieRelease.developer_info
    assert_equal %w[S1 S2 S3], info[:baie].map { |row| row["tier"] }
    info[:baie].each { |row| assert_equal %w[tier family model enabled configured], row.keys }
    assert_match(/\A\d+\z/, info[:schema_migration])
  end
end
