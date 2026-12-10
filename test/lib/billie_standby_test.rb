# Read-only standby middleware, edge header trust and the write fence hook. Needs the Rails test database only for the
# fence row tests: bin/rails test test/lib/billie_standby_test.rb
require "test_helper"
require "rack/mock"
require Rails.root.join("lib/billie_origin_guard").to_s
require Rails.root.join("lib/billie_write_fence").to_s
require Rails.root.join("lib/billie_standby").to_s

class BillieStandbyTest < ActiveSupport::TestCase
  SECRET = "s" * 48
  # Reports whether the request could have written, and what the fence thread-local saw.
  APP = lambda do |env|
    wrote = begin
      ActiveRecord::Base.connection_pool.with_connection { |c| c.execute("CREATE TEMP TABLE IF NOT EXISTS standby_probe (x int)") }
      "writable"
    rescue ActiveRecord::ReadOnlyError
      "prevented"
    end
    [200, {"content-type" => "text/plain"}, ["#{wrote}|#{BillieWriteFence.epoch.inspect}|#{env["billie.standby"]&.mode}"]]
  end

  def stack(process_env = {}, secret: SECRET)
    guard_env = secret ? {"BILLIE_ORIGIN_AUTH_SECRET" => secret} : {}
    BillieOriginGuard.new(BillieStandby.new(APP, process_env: process_env), env: guard_env)
  end

  def call(app, method: "GET", path: "/finance", headers: {})
    env = Rack::MockRequest.env_for("https://billieweather.com#{path}", :method => method)
    headers.each { |name, value| env["HTTP_#{name.upcase.tr("-", "_")}"] = value }
    status, response_headers, body = app.call(env)
    [status, response_headers, body.each.to_a.join]
  end

  def edge(extra = {}) = {"x-billie-origin-auth" => SECRET}.merge(extra)

  test "normal requests are untouched and no standby header is trusted without the origin secret" do
    status, _, body = call(stack, method: "POST", headers: edge)
    assert_equal [200, "writable|nil|normal"], [status, body]
    # A browser claiming the header: no guard secret configured, or a bad one.
    status, _, body = call(stack({}, secret: nil), method: "POST", headers: {"x-billie-standby" => "readonly"})
    assert_equal [200, "writable|nil|normal"], [status, body]
    assert_equal 403, call(stack, method: "POST", headers: {"x-billie-standby" => "readonly"}).first
  end

  test "an authenticated readonly header refuses writes with 503 and Retry-After, JSON for API clients" do
    %w[POST PUT PATCH DELETE].each do |method|
      status, headers, body = call(stack, method: method, path: "/api/client/v1/x", headers: edge("x-billie-standby" => "readonly"))
      assert_equal 503, status
      assert_equal "300", headers["retry-after"]
      assert_match "application/json", headers["content-type"]
      assert_equal "standby_readonly", JSON.parse(body)["error"]
    end
    status, headers, body = call(stack, method: "POST", headers: edge("x-billie-standby" => "readonly", "accept" => "text/html"))
    assert_equal 503, status
    assert_match "text/html", headers["content-type"]
    assert_includes body, "standby copy"
    assert_equal 503, call(stack, path: "/cable", headers: edge("x-billie-standby" => "readonly", "upgrade" => "websocket")).first
  end

  test "reads run inside while_preventing_writes and the age feeds the message" do
    status, _, body = call(stack, headers: edge("x-billie-standby" => "readonly", "x-billie-standby-age-seconds" => "420"))
    assert_equal [200, "prevented|nil|readonly"], [status, body]
    assert_equal "BillieWeather is running on its standby copy; data may be up to 7 minutes old; changes are paused.",
      BillieStandby.state_for({standby: "readonly", age: "420"}).message
    assert_includes BillieStandby.state_for({standby: "readonly"}).message, "data may be out of date"
    assert_equal 1, BillieStandby.state_for({standby: "readonly", age: "5"}).minutes
    assert_nil BillieStandby.state_for({standby: "readonly", age: "-1"}).age
    assert_equal 200, call(stack, method: "HEAD", headers: edge("x-billie-standby" => "readonly")).first
    assert_equal 200, call(stack, method: "OPTIONS", headers: edge("x-billie-standby" => "readonly")).first
  end

  test "BILLIE_STANDBY_MODE=readonly holds every request without any header, even write grants" do
    app = stack({"BILLIE_STANDBY_MODE" => "readonly"}, secret: nil)
    assert_equal 503, call(app, method: "POST").first
    assert_equal "prevented|nil|readonly", call(app).last
    app = stack({"BILLIE_STANDBY_MODE" => "readonly"})
    assert_equal 503, call(app, method: "POST", headers: edge("x-billie-standby" => "write", "x-billie-epoch" => "4")).first
  end

  test "a standby role is read-only unless the edge grants write with an epoch" do
    app = stack({"BILLIE_STANDBY_ROLE" => "standby"})
    assert_equal 503, call(app, method: "POST", headers: edge).first
    assert_equal 503, call(app, method: "POST", headers: edge("x-billie-standby" => "write")).first
    assert_equal 503, call(app, method: "POST", headers: edge("x-billie-standby" => "write", "x-billie-epoch" => "0")).first
    assert_equal 503, call(app, method: "POST", headers: edge("x-billie-standby" => "write", "x-billie-epoch" => "abc")).first
    status, _, body = call(app, method: "POST", headers: edge("x-billie-standby" => "write", "x-billie-epoch" => "12"))
    assert_equal [200, "writable|12|write"], [status, body]
    # A GET in write mode carries the epoch too: a GET that writes is fenced (WS08). Reads open no transaction.
    assert_equal "writable|12|write", call(app, headers: edge("x-billie-standby" => "write", "x-billie-epoch" => "12")).last
    refute BillieStandby.background_writes_allowed?("BILLIE_STANDBY_ROLE" => "standby")
    assert BillieStandby.background_writes_allowed?({})
  end

  test "a lazily enumerated body in write mode still runs inside the fence epoch, and closes inside it" do
    seen = []
    lazy = lambda do |_env|
      body = Enumerator.new { |out| seen << [:each, BillieWriteFence.epoch]; out << "ok" }
      body.define_singleton_method(:close) { seen << [:close, BillieWriteFence.epoch] }
      [200, {"content-type" => "text/event-stream"}, body]
    end
    app = BillieOriginGuard.new(BillieStandby.new(lazy, process_env: {"BILLIE_STANDBY_ROLE" => "standby"}), env: {"BILLIE_ORIGIN_AUTH_SECRET" => SECRET})
    env = Rack::MockRequest.env_for("https://billieweather.com/finance", method: "POST")
    edge("x-billie-standby" => "write", "x-billie-epoch" => "12").each { |name, value| env["HTTP_#{name.upcase.tr("-", "_")}"] = value }
    _, _, body = app.call(env)
    assert_nil BillieWriteFence.epoch, "the epoch is request-scoped"
    chunks = []
    body.each { |chunk| chunks << chunk } # as the server does: each with a block, then close
    body.close
    assert_equal ["ok"], chunks
    assert_equal [[:each, 12], [:close, 12]], seen
    assert_nil BillieWriteFence.epoch
    refute body.respond_to?(:to_ary), "an enumerator body is not advertised as an array"
    assert_equal ["x"], BillieStandby::ScopedBody.new(["x"], ->(&block) { BillieWriteFence.with_epoch(3, &block) }).to_ary
  end

  test "a read-only error or a fence refusal inside the app becomes 503" do
    boom = ->(_env) { raise ActiveRecord::ReadOnlyError, "write" }
    fenced = ->(_env) { raise BillieWriteFence::Fenced }
    assert_equal 503, call(BillieOriginGuard.new(BillieStandby.new(boom, process_env: {"BILLIE_STANDBY_MODE" => "readonly"}), env: {}), path: "/api/x").first
    status, _, body = call(BillieOriginGuard.new(BillieStandby.new(fenced, process_env: {"BILLIE_STANDBY_ROLE" => "standby"}),
      env: {"BILLIE_ORIGIN_AUTH_SECRET" => SECRET}), method: "POST", path: "/api/x",
      headers: edge("x-billie-standby" => "write", "x-billie-epoch" => "3"))
    assert_equal [503, "write_fenced"], [status, JSON.parse(body)["error"]]
  end

  test "a read-only request runs with the database-level read-only flag set" do
    flag = ->(_env) { [200, {}, [BillieWriteFence.readonly?.to_s]] }
    app = BillieOriginGuard.new(BillieStandby.new(flag, process_env: {}), env: {"BILLIE_ORIGIN_AUTH_SECRET" => SECRET})
    assert_equal "true", call(app, headers: edge("x-billie-standby" => "readonly")).last
    assert_equal "false", call(app, headers: edge).last
    assert_equal "false", call(app, headers: edge("x-billie-standby" => "write", "x-billie-epoch" => "2")).last
  end

  test "the banner renders only in read-only mode" do
    render = ->(state) { ApplicationController.renderer.new("billie.standby" => state).render(partial: "shared/billie_standby_banner") }
    html = render.call(BillieStandby.state_for({standby: "readonly", age: "600"}))
    assert_includes html, "standby copy; data may be up to 10 minutes old; changes are paused"
    assert_empty render.call(BillieStandby.state_for({})).strip
    assert_empty render.call(nil).strip
  end

  # ---- write fence -------------------------------------------------------------------------------

  def with_fence_table(epoch: 5, writer: "cloud")
    connection = ActiveRecord::Base.connection
    connection.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
    connection.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY CHECK (id = 1), epoch bigint NOT NULL, writer text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())")
    connection.execute("INSERT INTO billie_release.write_fence (id, epoch, writer) VALUES (1, #{epoch}, '#{writer}')")
    yield connection
  end

  test "the fence passes for the owning epoch and refuses stale, newer-but-fenced and foreign writers" do
    with_fence_table(epoch: 5, writer: "cloud") do |connection|
      BillieWriteFence.with_epoch(5) { assert_nothing_raised { BillieWriteFence.check!(connection) } }
      BillieWriteFence.with_epoch(4) { assert_raises(BillieWriteFence::Fenced) { BillieWriteFence.check!(connection) } }
      assert_equal "5", connection.select_value("SELECT epoch FROM billie_release.write_fence").to_s
      BillieWriteFence.with_epoch(6) { assert_nothing_raised { BillieWriteFence.check!(connection) } }
      connection.clear_query_cache
      assert_equal 6, connection.select_value("SELECT epoch FROM billie_release.write_fence")
      connection.execute("UPDATE billie_release.write_fence SET epoch = 9, writer = 'none'")
      BillieWriteFence.with_epoch(6) { assert_raises(BillieWriteFence::Fenced) { BillieWriteFence.check!(connection) } }
      BillieWriteFence.with_epoch(9) { assert_raises(BillieWriteFence::Fenced) { BillieWriteFence.check!(connection) } }
    end
  end

  test "a claim by a newer epoch is refused while the fence says local or none at that epoch" do
    with_fence_table(epoch: 7, writer: "local") do |connection|
      BillieWriteFence.with_epoch(7) { assert_raises(BillieWriteFence::Fenced) { BillieWriteFence.check!(connection) } }
      BillieWriteFence.with_epoch(8) { assert_nothing_raised { BillieWriteFence.check!(connection) } } # newer cloud grant claims it
    end
  end

  test "a missing fence table or row refuses, and nothing is checked without an epoch" do
    connection = ActiveRecord::Base.connection
    assert_nothing_raised { BillieWriteFence.check!(connection) }
    refute BillieWriteFence.active?
    connection.execute("SAVEPOINT fence_probe")
    BillieWriteFence.with_epoch(1) { assert_raises(ActiveRecord::StatementInvalid) { BillieWriteFence.check!(connection) } }
    connection.execute("ROLLBACK TO SAVEPOINT fence_probe")
    assert_nil BillieWriteFence.epoch
  end

  test "the adapter hook is installed on the real PostgreSQL adapter" do
    assert_includes ActiveRecord::Base.connection.class.ancestors, BillieWriteFence::Adapter
  end

  test "parse_epoch accepts positive integers only" do
    assert_equal 12, BillieWriteFence.parse_epoch(" 12 ")
    [nil, "", "0", "-1", "1.5", "abc", "1" * 19].each { |value| assert_nil BillieWriteFence.parse_epoch(value), value.inspect }
  end

  # The adapter hook, against a scripted connection: BEGIN, then the check, ROLLBACK when it fails.
  class FakeConnection
    attr_reader :log

    def initialize(row) = (@row = row; @log = [])

    def begin_db_transaction = @log << "BEGIN"
    def open_transactions = 0
    def write_query?(sql) = !sql.start_with?("SELECT")
    def preprocess_query(sql) = (@log << "SQL"; sql)

    def internal_execute(sql, *, **) = @log << sql

    def internal_exec_query(sql, *, **)
      @log << sql.split.first
      rows = @row
      Struct.new(:rows) { def to_a = rows }.new(sql.start_with?("SELECT") ? [rows].compact : [])
    end

    prepend BillieWriteFence::Adapter
  end

  test "begin_db_transaction checks the fence right after BEGIN and rolls back when fenced" do
    owned = FakeConnection.new({"epoch" => 3, "writer" => "cloud"})
    BillieWriteFence.with_epoch(3) { owned.begin_db_transaction }
    assert_equal %w[BEGIN SELECT], owned.log
    stale = FakeConnection.new({"epoch" => 4, "writer" => "cloud"})
    BillieWriteFence.with_epoch(3) { assert_raises(BillieWriteFence::Fenced) { stale.begin_db_transaction } }
    assert_equal ["BEGIN", "SELECT", "ROLLBACK"], stale.log
    idle = FakeConnection.new({"epoch" => 4, "writer" => "cloud"})
    idle.begin_db_transaction
    assert_equal ["BEGIN"], idle.log
    readonly = FakeConnection.new({"epoch" => 3, "writer" => "cloud"})
    BillieWriteFence.with_readonly { readonly.begin_db_transaction }
    assert_equal ["BEGIN", "SET TRANSACTION READ ONLY"], readonly.log
    assert_not BillieWriteFence.readonly?
    unwrapped = FakeConnection.new({"epoch" => 3, "writer" => "cloud"})
    BillieWriteFence.with_epoch(3) { unwrapped.send(:preprocess_query, "INSERT INTO t VALUES (1)") }
    assert_equal %w[SELECT SQL], unwrapped.log
  end
end
