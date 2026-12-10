require "socket"
require "ipaddr"

# Refuses real outbound network connections for the whole Rails test run (PWA-118).
#
# Tests must use synthetic or mocked providers. Without this guard a test that forgets to inject a fake
# transport would silently call a real provider (or fail only when the network happens to be down).
# Loopback is allowed: the test database, Capybara's server, Selenium/chromedriver and tests that start a
# throwaway TCPServer all use it. Unix sockets are not TCP and are unaffected.
#
# Escape hatch for a deliberate local experiment: BILLIE_TEST_NETWORK_ALLOW="host1,host2". Do not use it in CI.
#
# The error is an Exception (not a StandardError) so production code that does `rescue StandardError` or
# `rescue Timeout::Error` around a network call cannot swallow it and let the test pass by accident.
module NetworkGuard
  class Blocked < Exception # rubocop:disable Lint/InheritException
  end

  LOOPBACK_NAMES = %w[localhost localhost. 127.0.0.1 ::1 0.0.0.0 ::].freeze

  module_function

  def allowed?(host)
    name = host.to_s.downcase.delete_prefix("[").delete_suffix("]")
    return true if name.empty? || LOOPBACK_NAMES.include?(name) || name.end_with?(".localhost")
    return true if ENV["BILLIE_TEST_NETWORK_ALLOW"].to_s.split(",").map { |entry| entry.strip.downcase }.include?(name)
    name.match?(/\A[0-9.]+\z/) && IPAddr.new(name, Socket::AF_INET).loopback?
  rescue IPAddr::InvalidAddressError
    false
  end

  def check!(host, port = nil)
    return if allowed?(host)
    raise Blocked, "Real network access is blocked in tests: #{host}:#{port}. Inject a fake transport or provider (see test/support/managed_ai_helpers.rb)."
  end

  module SocketTcp
    def tcp(host, port, *args, **options, &block)
      NetworkGuard.check!(host, port)
      super
    end
  end

  module TcpSocketNew
    # TCPServer inherits these constructors, but binds a listener rather than connecting to a peer.
    def new(host, port, *args, **options, &block)
      NetworkGuard.check!(host, port) unless self <= TCPServer
      super
    end

    # IO.open does not go through `new`, so TCPSocket.open needs its own check.
    def open(host, port, *args, **options, &block)
      NetworkGuard.check!(host, port) unless self <= TCPServer
      super
    end
  end

  # Net::HTTP resolves and connects through paths that differ between Ruby versions (Socket.tcp, TCPSocket.open); checking
  # the target before #connect covers all of them, including a proxy address.
  module NetHttpConnect
    def connect
      NetworkGuard.check!(address, port)
      NetworkGuard.check!(proxy_address, proxy_port) if proxy?
      super
    end
  end
end

Socket.singleton_class.prepend(NetworkGuard::SocketTcp)
TCPSocket.singleton_class.prepend(NetworkGuard::TcpSocketNew)
require "net/http"
Net::HTTP.prepend(NetworkGuard::NetHttpConnect)
