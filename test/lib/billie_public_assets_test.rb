require "test_helper"
require "tmpdir"

class BilliePublicAssetsTest < ActiveSupport::TestCase
  setup do
    @dir = Pathname.new(Dir.mktmpdir("billie-public-assets"))
    File.write(@dir.join("app.css"), "body { color: red }")
    BilliePublicAssets.root = @dir
    BilliePublicAssets.reset!
  end

  teardown do
    BilliePublicAssets.root = nil
    BilliePublicAssets.reset!
    FileUtils.rm_rf(@dir)
  end

  def digest_of(text) = Digest::SHA256.hexdigest(text)[0, 16]

  test "a public file gets its content digest; anything else is unchanged" do
    assert_equal "/app.css?v=#{digest_of("body { color: red }")}", BilliePublicAssets.path("/app.css")
    assert_equal "/missing.css", BilliePublicAssets.path("/missing.css")
    assert_equal "/../secret.css", BilliePublicAssets.path("/../secret.css")
    assert_equal "/nested/app.css", BilliePublicAssets.path("/nested/app.css")
    assert_equal "/app.png", BilliePublicAssets.path("/app.png")
  end

  test "an edited file gets a new version" do
    before = BilliePublicAssets.digest("/app.css")
    File.write(@dir.join("app.css"), "body { color: blue; }")
    File.utime(Time.now + 5, Time.now + 5, @dir.join("app.css"))
    refute_equal before, BilliePublicAssets.digest("/app.css")
    assert_equal digest_of("body { color: blue; }"), BilliePublicAssets.digest("/app.css")
  end

  def call(path, query = "", status: 200, method: "GET")
    app = ->(_env) { [status, {"cache-control" => "public, max-age=31536000"}, ["x"]] }
    _, headers, = BilliePublicAssets::Middleware.new(app).call("REQUEST_METHOD" => method, "PATH_INFO" => path, "QUERY_STRING" => query)
    headers["cache-control"]
  end

  test "only the current version of a file is immutable; stale or unknown versions are never stored" do
    current = BilliePublicAssets.digest("/app.css")
    assert_equal BilliePublicAssets::IMMUTABLE, call("/app.css", "v=#{current}")
    assert_equal BilliePublicAssets::IMMUTABLE, call("/app.css", "v=#{current}", method: "HEAD")
    assert_equal "no-store", call("/app.css", "v=0123456789abcdef")
    assert_equal "no-store", call("/missing.css", "v=0123456789abcdef")
    assert_equal "no-store", call("/app.css", "v=#{current}", status: 404)
  end

  test "an app that rewrites PATH_INFO (Warden's 401) still gets no-store, never its own cache header" do
    rewriting = lambda do |env|
      env["PATH_INFO"] = "/unauthenticated"
      [401, {"cache-control" => "no-cache"}, ["unauthorized"]]
    end
    env = {"REQUEST_METHOD" => "GET", "PATH_INFO" => "/app.js", "QUERY_STRING" => "v=0123456789abcdef"}
    _, headers, = BilliePublicAssets::Middleware.new(rewriting).call(env)
    assert_equal "no-store", headers["cache-control"]
  end

  test "requests without exactly one valid v parameter are untouched" do
    current = BilliePublicAssets.digest("/app.css")
    untouched = "public, max-age=31536000"
    assert_equal untouched, call("/app.css")
    assert_equal untouched, call("/app.css", "v=#{current}&x=1")
    assert_equal untouched, call("/app.css", "v=NOTHEX")
    assert_equal untouched, call("/app.css", "v=#{current}", method: "POST")
    assert_equal untouched, call("/app/settings", "v=#{current}")
  end

  test "the real public files are versioned and views can build the URL" do
    BilliePublicAssets.root = nil
    BilliePublicAssets.reset!
    assert_match %r{\A/billie\.css\?v=[0-9a-f]{16}\z}, BilliePublicAssets.path("/billie.css")
    assert_equal BilliePublicAssets.path("/billie.js"), ActionController::Base.helpers.billie_public_asset_path("/billie.js")
    assert_includes Rails.application.middleware.map(&:klass), BilliePublicAssets::Middleware
  end
end
