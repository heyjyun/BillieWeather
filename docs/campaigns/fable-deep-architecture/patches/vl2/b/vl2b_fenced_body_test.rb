# VL2-b adversarial: row 15 (FencedBody). Run: bundle exec ruby -Itest test/vl2b/vl2b_fenced_body_test.rb
require "test_helper"
require "rack/mock"
require Rails.root.join("lib/billie_origin_guard").to_s
require Rails.root.join("lib/billie_write_fence").to_s
require Rails.root.join("lib/billie_standby").to_s

module Vl2bStack
  SECRET = "s" * 48
  def run_stack(inner, epoch: "12")
    app = BillieOriginGuard.new(BillieStandby.new(inner, process_env: {"BILLIE_STANDBY_ROLE" => "standby"}), env: {"BILLIE_ORIGIN_AUTH_SECRET" => SECRET})
    env = Rack::MockRequest.env_for("https://billieweather.com/finance", method: "POST")
    headers = {"x-billie-origin-auth" => SECRET, "x-billie-standby" => "write", "x-billie-epoch" => epoch}
    headers.each { |name, value| env["HTTP_#{name.upcase.tr("-", "_")}"] = value }
    app.call(env)
  end

end

class Vl2bFencedBodyTest < ActiveSupport::TestCase
  SECRET = Vl2bStack::SECRET

  include Vl2bStack

  test "exception mid-stream: epoch seen before the raise, restored after, close still fenced" do
    seen = []
    inner = ->(_env) {
      body = Enumerator.new { |out| seen << BillieWriteFence.epoch; out << "a"; raise IOError, "client gone" }
      body.define_singleton_method(:close) { seen << [:close, BillieWriteFence.epoch] }
      [200, {}, body]
    }
    _, _, body = run_stack(inner)
    assert_raises(IOError) { body.each { |_| } }
    assert_nil BillieWriteFence.epoch
    body.close
    assert_equal [12, [:close, 12]], seen
    assert_nil BillieWriteFence.epoch
  end

  test "close without each, and a body without close" do
    seen = []
    inner = ->(_env) {
      body = Enumerator.new { |out| out << "a" }
      body.define_singleton_method(:close) { seen << BillieWriteFence.epoch }
      [200, {}, body]
    }
    _, _, body = run_stack(inner)
    body.close
    assert_equal [12], seen
    _, _, plain = run_stack(->(_env) { [200, {}, Enumerator.new { |o| o << "x" }] })
    assert_nothing_raised { plain.close }
  end

  test "Rack::BodyProxy around a lazy body (as Rails executor/middleware add)" do
    seen = []
    inner = ->(_env) {
      lazy = Enumerator.new { |out| seen << BillieWriteFence.epoch; out << "a" }
      [200, {}, Rack::BodyProxy.new(lazy) { seen << [:proxy_close, BillieWriteFence.epoch] }]
    }
    _, _, body = run_stack(inner)
    body.each { |_| }
    body.close
    assert_equal [12, [:proxy_close, 12]], seen
  end

  test "external iteration (Enumerator#next runs the block in another fiber) still sees the epoch" do
    seen = []
    inner = ->(_env) { [200, {}, Enumerator.new { |out| seen << BillieWriteFence.epoch; out << "a" }] }
    _, _, body = run_stack(inner)
    # a server that iterates with each; inside, the app's enumerator may itself be externally iterated
    body.each { |_| }
    e = Enumerator.new { |o| seen << [:fiber, BillieWriteFence.epoch]; o << 1 }
    BillieWriteFence.with_epoch(12) { e.next }
    assert_equal [12, [:fiber, 12]], seen
  end

  test "Rack 3 streaming body (responds only to call) is broken by the wrapper" do
    called = []
    streaming = Object.new
    streaming.define_singleton_method(:call) { |stream| called << BillieWriteFence.epoch; stream.write("x") }
    _, _, body = run_stack(->(_env) { [200, {}, streaming] })
    assert body.respond_to?(:call), "FencedBody hides #call from the server (Rack 3 streaming body)"
  end
end

# No transactional wrapper: the fence is checked at BEGIN of a real transaction.
class Vl2bFencedBodyRealTxTest < ActiveSupport::TestCase
  self.use_transactional_tests = false
  include Vl2bStack

  test "real write in a lazy body against a fence owned by someone else is refused" do
    c = ActiveRecord::Base.connection
    c.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
    c.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY CHECK (id = 1), epoch bigint NOT NULL, writer text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())")
    c.execute("INSERT INTO billie_release.write_fence (id, epoch, writer) VALUES (1, 20, 'none')")
    c.execute("CREATE TABLE vl2b_probe (x int)")
    inner = ->(_env) { [200, {}, Enumerator.new { |out| ActiveRecord::Base.transaction { c.execute("INSERT INTO vl2b_probe VALUES (1)") }; out << "wrote" }] }
    _, _, body = run_stack(inner)
    assert_raises(BillieWriteFence::Fenced) { body.each { |_| } }
    assert_equal 0, c.select_value("SELECT count(*) FROM vl2b_probe").to_i
  ensure
    c.execute("DROP TABLE IF EXISTS vl2b_probe; DROP TABLE IF EXISTS billie_release.write_fence")
  end
end
