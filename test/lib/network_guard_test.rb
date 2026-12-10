require "test_helper"
require "net/http"

# PWA-118: the Rails test run refuses real outbound connections (test/support/network_guard.rb).
class NetworkGuardTest < ActiveSupport::TestCase
  test "Net::HTTP to a public host is refused before any connection is attempted" do
    assert_raises(NetworkGuard::Blocked) { Net::HTTP.get(URI("http://example.com/")) }
    assert_raises(NetworkGuard::Blocked) { Net::HTTP.get(URI("https://api.openai.com/v1/models")) }
  end

  test "raw TCP sockets to a public host or address are refused" do
    assert_raises(NetworkGuard::Blocked) { TCPSocket.new("example.com", 80) }
    assert_raises(NetworkGuard::Blocked) { TCPSocket.open("203.0.113.9", 80) }
    assert_raises(NetworkGuard::Blocked) { Socket.tcp("example.com", 443) }
  end

  test "the refusal cannot be swallowed by rescue StandardError" do
    swallowed = false
    begin
      begin
        Net::HTTP.get(URI("http://example.com/"))
      rescue => _error
        swallowed = true
      end
    rescue NetworkGuard::Blocked
      nil
    end
    refute swallowed
  end

  test "loopback connections still work" do
    server = TCPServer.new("127.0.0.1", 0)
    port = server.addr[1]
    thread = Thread.new { server.accept.tap { |client| client.write("ok") }.close }
    assert_equal "ok", TCPSocket.new("127.0.0.1", port).read
    thread.join
  ensure
    server&.close
  end

  test "allowed? covers loopback names and the explicit allow list only" do
    %w[localhost 127.0.0.1 ::1 [::1] 127.0.0.5 app.localhost].each { |host| assert NetworkGuard.allowed?(host), host }
    %w[example.com 10.0.0.1 192.168.1.5 api.stripe.com].each { |host| refute NetworkGuard.allowed?(host), host }
    original = ENV["BILLIE_TEST_NETWORK_ALLOW"]
    ENV["BILLIE_TEST_NETWORK_ALLOW"] = "Fixture.test, other.test"
    assert NetworkGuard.allowed?("fixture.test")
    refute NetworkGuard.allowed?("third.test")
  ensure
    ENV["BILLIE_TEST_NETWORK_ALLOW"] = original
  end
end
