require "test_helper"

# Two adapters stand in for two Cloud Run instances sharing one database.
class ActionCable::SubscriptionAdapter::BilliePostgresqlTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  Config = Struct.new(:cable, :logger)
  FakeServer = Struct.new(:config, :logger, :mutex, :event_loop)

  setup do
    @servers = []
  end

  teardown do
    @adapters&.each(&:shutdown)
    @servers.each { |s| s.event_loop.stop }
  end

  def adapter
    config = Config.new({adapter: "billie_postgresql", channel_prefix: "billie_test"}, Rails.logger)
    server = FakeServer.new(config, Rails.logger, Monitor.new, ActionCable::Connection::StreamEventLoop.new)
    @servers << server
    (@adapters ||= []) << ActionCable::SubscriptionAdapter::BilliePostgresql.new(server)
    @adapters.last
  end

  def wait_for(timeout = 5)
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + timeout
    until yield
      flunk "timed out" if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
      sleep 0.05
    end
  end

  def listener_backends
    ActiveRecord::Base.uncached { ActiveRecord::Base.connection.select_values("SELECT pid FROM pg_stat_activity WHERE application_name LIKE 'ActionCable-PID-%'") }
  end

  test "a message broadcast by one instance reaches subscribers on another" do
    a = adapter
    b = adapter
    received = Queue.new
    subscribed = Queue.new
    a.subscribe("action_cable/user-1", ->(message) { received << message }, -> { subscribed << true })
    Timeout.timeout(5) { subscribed.pop }
    b.broadcast("action_cable/user-1", {type: "disconnect"}.to_json)
    assert_equal({"type" => "disconnect"}, JSON.parse(Timeout.timeout(5) { received.pop }))
  end

  test "the listener reconnects and listens again after its session is terminated" do
    a = adapter
    received = Queue.new
    subscribed = Queue.new
    a.subscribe("action_cable/user-2", ->(message) { received << message }, -> { subscribed << true })
    Timeout.timeout(5) { subscribed.pop }
    pids = listener_backends
    assert_equal 1, pids.size
    ActiveRecord::Base.connection.execute("SELECT pg_terminate_backend(#{Integer(pids.first)})")
    wait_for { (listener_backends - pids).any? }
    sleep 1.2 # one wait_for_notify cycle, so LISTEN has been reissued
    adapter.broadcast("action_cable/user-2", "after-reconnect")
    assert_equal "after-reconnect", Timeout.timeout(5) { received.pop }
  end

  test "an idle listener releases its database session and reopens on demand" do
    a = adapter
    listener = a.send(:listener)
    listener.instance_variable_set(:@idle_seconds, 0.2)
    callback = ->(_) {}
    subscribed = Queue.new
    a.subscribe("action_cable/user-3", callback, -> { subscribed << true })
    Timeout.timeout(5) { subscribed.pop }
    assert_equal 1, listener_backends.size
    a.unsubscribe("action_cable/user-3", callback)
    wait_for { listener_backends.empty? }
    a.subscribe("action_cable/user-3", callback, -> { subscribed << true })
    Timeout.timeout(5) { subscribed.pop }
    assert_equal 1, listener_backends.size
    assert_equal 2, listener.connections
  end

  test "the listener session drops the pooler host suffix and keeps TLS settings" do
    url = ActionCable::SubscriptionAdapter::BilliePostgresql.listen_url({}, {host: "ep-x-pooler.c-8.us-east-2.aws.neon.tech", database: "neondb",
                                               username: "billie_rails_runtime", password: "p", sslmode: "verify-full",
                                               sslrootcert: "/etc/ssl/certs/ca-certificates.crt"})
    assert_equal "ep-x.c-8.us-east-2.aws.neon.tech", url[:host]
    assert_equal "verify-full", url[:sslmode]
    assert_equal "/etc/ssl/certs/ca-certificates.crt", url[:sslrootcert]
    assert_equal "postgresql://override", ActionCable::SubscriptionAdapter::BilliePostgresql.listen_url({"BILLIE_CABLE_DATABASE_URL" => "postgresql://override"}, {})
  end
end
