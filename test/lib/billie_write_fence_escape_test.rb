# Execution paths of a standby (Cloud) request that used to escape the Neon write fence (WS08, fable-deep-architecture;
# docs/architecture/FAILOVER_WRITE_INVARIANTS.md). The fence row says epoch 9 / writer none: the Mac has started
# failback. The request still carries the stale epoch 5. Every path tries to INSERT into fd08_probe on a real
# connection; a row that commits is an escape. Needs the Rails test database:
#   bin/rails test test/lib/billie_write_fence_escape_test.rb
require "test_helper"
require "rack/mock"
require Rails.root.join("lib/billie_origin_guard").to_s
require Rails.root.join("lib/billie_write_fence").to_s
require Rails.root.join("lib/billie_standby").to_s

class Fd08ProbeJob < ActiveJob::Base
  self.queue_adapter = ActiveJob::QueueAdapters::AsyncAdapter.new(min_threads: 1, max_threads: 1)
  def perform(tag) = Fd08Escape.write(tag, tx: true)
end

module Fd08Escape
  module_function
  def write(tag, tx:)
    ActiveRecord::Base.connection_pool.with_connection do |c|
      sql = "INSERT INTO fd08_probe (tag) VALUES (#{c.quote(tag)})"
      tx ? c.transaction { c.execute(sql) } : c.execute(sql)
    end
    :committed
  rescue BillieWriteFence::Fenced, ActiveRecord::ReadOnlyError, ActiveRecord::StatementInvalid => e
    e.class.name
  end
end

class Fd08LiveController < ActionController::Metal
  include ActionController::Live
  def show
    response.headers["content-type"] = "text/event-stream"
    response.stream.write("first\n")
    sleep 0.3 # the request thread has left the middleware by now
    response.stream.write(Fd08Escape.write("live", tx: true).to_s)
  ensure
    response.stream.close
  end
end

class BillieWriteFenceEscapeTest < ActiveSupport::TestCase
  self.use_transactional_tests = false
  SECRET = "s" * 48

  setup do
    c = ActiveRecord::Base.connection
    c.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
    c.execute("DROP TABLE IF EXISTS billie_release.write_fence")
    c.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY CHECK (id = 1), epoch bigint NOT NULL, writer text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())")
    c.execute("INSERT INTO billie_release.write_fence VALUES (1, 9, 'none')")
    c.execute("DROP TABLE IF EXISTS fd08_probe")
    c.execute("CREATE TABLE fd08_probe (tag text)")
  end

  teardown do
    c = ActiveRecord::Base.connection
    c.execute("DROP TABLE IF EXISTS fd08_probe")
    c.execute("DROP TABLE IF EXISTS billie_release.write_fence")
  end

  # The process is a standby (what zz_billie_standby.rb does at boot with BILLIE_STANDBY_ROLE=standby).
  def standby_process
    BillieWriteFence.default_deny = BillieWriteFence.default_deny_for?("BILLIE_STANDBY_ROLE" => "standby")
    yield
  ensure
    BillieWriteFence.default_deny = false
  end

  def tags = ActiveRecord::Base.connection.select_values("SELECT tag FROM fd08_probe ORDER BY 1")

  def request(app, method:, standby: "write", epoch: "5")
    stack = BillieOriginGuard.new(BillieStandby.new(app, process_env: {"BILLIE_STANDBY_ROLE" => "standby"}), env: {"BILLIE_ORIGIN_AUTH_SECRET" => SECRET})
    env = Rack::MockRequest.env_for("https://billieweather.com/api/x", method: method)
    env["HTTP_X_BILLIE_ORIGIN_AUTH"] = SECRET
    env["HTTP_X_BILLIE_STANDBY"] = standby if standby
    env["HTTP_X_BILLIE_EPOCH"] = epoch if epoch
    standby_process do
      status, _, body = stack.call(env)
      out = +""
      body.each { |chunk| out << chunk.to_s } # as the server does
      body.close if body.respond_to?(:close)
      yield if block_given? # background work of the request, still in the standby process
      [status, out]
    end
  end

  test "A baseline: a write in a transaction inside the action is fenced" do
    request(->(_e) { [200, {}, [Fd08Escape.write("a-tx", tx: true).to_s]] }, method: "POST")
    request(->(_e) { [200, {}, [Fd08Escape.write("a-bare", tx: false).to_s]] }, method: "POST")
    assert_equal [], tags
  end

  test "B 63e770e6: writes of a lazily enumerated body (transaction and bare statement) and of close are fenced" do
    lazy = lambda do |_e|
      body = Enumerator.new { |out| out << Fd08Escape.write("b-tx", tx: true).to_s << Fd08Escape.write("b-bare", tx: false).to_s }
      body.define_singleton_method(:close) { Fd08Escape.write("b-close", tx: true) }
      [200, {}, body]
    end
    request(lazy, method: "POST")
    assert_equal [], tags
  end

  test "E a thread started by the request is fenced" do
    threads = []
    request(->(_e) { threads << Thread.new { [Fd08Escape.write("e-thread", tx: true), Fd08Escape.write("e-bare", tx: false)] }; [200, {}, ["ok"]] }, method: "POST") { threads.each(&:join) }
    assert_equal [], tags, "thread result: #{threads.map(&:value).inspect}"
  end

  test "F an async Active Job enqueued by the request is fenced" do
    request(->(_e) { Fd08ProbeJob.perform_later("f-job"); [200, {}, ["ok"]] }, method: "POST") { sleep 1.0 }
    assert_equal [], tags
  end

  test "G a GET that writes in write mode is fenced" do
    _, out = request(->(_e) { [200, {}, [Fd08Escape.write("g-get", tx: true).to_s]] }, method: "GET")
    assert_equal [], tags, "GET write result: #{out}"
  end

  test "H an ActionController::Live action that writes after the request thread returned is fenced" do
    _, out = request(Fd08LiveController.action(:show), method: "POST")
    assert_equal [], tags, "live output: #{out.inspect}"
  end

  test "R1 read-only standby: a thread started by a GET cannot write" do
    threads = []
    request(->(_e) { threads << Thread.new { Fd08Escape.write("r-thread", tx: true) }; [200, {}, ["ok"]] }, method: "GET", standby: "readonly", epoch: nil) { threads.each(&:join) }
    assert_equal [], tags, "thread result: #{threads.map(&:value).inspect}"
  end

  test "R2 read-only standby: a lazy body of a GET cannot write" do
    lazy = ->(_e) { [200, {}, Enumerator.new { |out| out << Fd08Escape.write("r-lazy", tx: true).to_s }] }
    _, out = request(lazy, method: "GET", standby: "readonly", epoch: nil)
    assert_equal [], tags, "lazy result: #{out}"
  end

  test "F2 the same job under the owning epoch still commits (no false refusal)" do
    ActiveRecord::Base.connection.execute("UPDATE billie_release.write_fence SET epoch = 5, writer = 'cloud'")
    request(->(_e) { Fd08ProbeJob.perform_later("f2-job"); [200, {}, [Fd08Escape.write("f2-req", tx: true).to_s]] }, method: "POST") { sleep 1.0 }
    _, out = request(->(_e) { [200, {}, [Fd08Escape.write("f2-get", tx: true).to_s]] }, method: "GET")
    assert_equal %w[f2-get f2-job f2-req], tags, out
  end

  test "R3 standby process, no request at all (console, rake, boot hook): nothing can be written" do
    standby_process { Fd08Escape.write("r-none", tx: true); Fd08Escape.write("r-none-bare", tx: false) }
    assert_equal [], tags
    Fd08Escape.write("not-standby", tx: true) # default deny is off outside a standby process
    assert_equal %w[not-standby], tags
  end

  test "default deny follows BILLIE_STANDBY_ROLE, with one explicit maintenance opt-out, and spares a guarded Cloud job" do
    assert BillieWriteFence.default_deny_for?("BILLIE_STANDBY_ROLE" => " Standby ")
    refute BillieWriteFence.default_deny_for?({})
    refute BillieWriteFence.default_deny_for?("BILLIE_STANDBY_MODE" => "readonly")
    refute BillieWriteFence.default_deny_for?("BILLIE_STANDBY_ROLE" => "standby", "BILLIE_STANDBY_UNFENCED_WRITES" => "maintenance")
    assert BillieWriteFence.default_deny_for?("BILLIE_STANDBY_ROLE" => "standby", "BILLIE_STANDBY_UNFENCED_WRITES" => "1")
    standby_process do
      assert BillieWriteFence.denied?
      BillieWriteFence.with_epoch(5) { refute BillieWriteFence.denied? }
      BillieJobGuard.with_enforcement("BILLIE_JOB_EPOCH" => "5", "BILLIE_JOB_FENCE" => "1") { refute BillieWriteFence.denied? }
      BillieJobGuard.with_enforcement("BILLIE_JOB_EPOCH" => "5", "BILLIE_JOB_LEASE_FILE" => "/nonexistent") { assert BillieWriteFence.denied? }
    end
    refute BillieWriteFence.denied?
  end

  test "a guarded job enforced only on its thread cannot write outside a transaction on a standby process" do
    # Thread-level enforcement does not make PostgreSQL refuse an autocommit statement (only enforce! sets the
    # session read-only), so the default deny must still refuse it; a transaction re-reads the fence row instead.
    standby_process do
      BillieJobGuard.with_enforcement("BILLIE_JOB_EPOCH" => "5", "BILLIE_JOB_FENCE" => "1") do
        refute BillieJobGuard.session_guard?
        assert_equal "ActiveRecord::ReadOnlyError", Fd08Escape.write("thread-guard-autocommit", tx: false)
      end
    end
    assert_equal 0, ActiveRecord::Base.connection.select_value("SELECT count(*) FROM fd08_probe").to_i
  end

  test "a fenced write is a read-only refusal, and a Rack 3 streaming body keeps the scope" do
    assert_operator BillieWriteFence::Fenced, :<, ActiveRecord::ReadOnlyError
    seen = []
    streaming = Object.new
    streaming.define_singleton_method(:call) { |stream| seen << BillieWriteFence.epoch; stream << "x" }
    body = BillieStandby::ScopedBody.new(streaming, ->(&block) { BillieWriteFence.with_epoch(7, &block) })
    assert body.respond_to?(:call)
    refute body.respond_to?(:each)
    body.call([])
    assert_equal [7], seen
  end
end
