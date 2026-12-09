require "test_helper"

# Cable actions are fenced like HTTP writes, and a fenced socket is closed (app/channels/application_cable/channel.rb).
class BillieFencedCableTest < ActiveSupport::TestCase
  class FakeConnection
    attr_reader :billie_fence_epoch, :closed, :logger, :identifiers

    def initialize(epoch) = (@billie_fence_epoch = epoch; @closed = nil; @identifiers = []; @logger = Logger.new(nil))
    def close(**options) = @closed = options
    def subscriptions = nil
    def server = nil
  end

  class ProbeChannel < ApplicationCable::Channel
    cattr_accessor :seen, :boom

    def act(_data)
      self.class.seen = BillieWriteFence.epoch
      raise BillieWriteFence::Fenced if self.class.boom
    end
  end

  setup { ProbeChannel.seen = ProbeChannel.boom = nil }

  def channel(epoch) = ProbeChannel.new(FakeConnection.new(epoch), "probe", {})

  test "actions of a socket opened in failover-write run with its epoch and others do not" do
    channel(11).perform_action("action" => "act")
    assert_equal 11, ProbeChannel.seen
    channel(nil).perform_action("action" => "act")
    assert_nil ProbeChannel.seen
    assert_nil BillieWriteFence.epoch
  end

  test "a fenced action closes the socket without reconnect" do
    ProbeChannel.boom = true
    probe = channel(11)
    probe.perform_action("action" => "act")
    assert_equal({reason: "write_fenced", reconnect: false}, probe.connection.closed)
  end

  test "the periodic check closes a socket whose epoch no longer owns the fence, and ignores sockets without one" do
    quiet = channel(nil)
    quiet.billie_fence_check
    assert_nil quiet.connection.closed
    stale = channel(3) # no fence table in the test database: fails closed
    ActiveRecord::Base.connection.execute("SAVEPOINT cable_fence")
    stale.billie_fence_check
    ActiveRecord::Base.connection.execute("ROLLBACK TO SAVEPOINT cable_fence")
    assert_equal "write_fenced", stale.connection.closed[:reason]
  end

  test "the periodic check is registered" do
    assert_equal [30], ApplicationCable::Channel.periodic_timers.map { |_callback, options| options[:every].to_i }
  end
end
