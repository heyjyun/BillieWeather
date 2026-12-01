# frozen_string_literal: true

require "action_cable"
require "action_cable/subscription_adapter/postgresql"
require "uri"

# Action Cable messages between instances over PostgreSQL LISTEN/NOTIFY, replacing Redis on Cloud Run.
#
# Today the only cross-instance message is UserSession.disconnect_live_updates (close a signed-out account's
# page connections everywhere); CableReady is initialized on pages but nothing broadcasts. Differences from
# Rails' built-in PostgreSQL adapter, which is not safe on Neon:
#
# - Neon's pooler (PgBouncer, transaction mode) cannot LISTEN. The listener therefore opens its own session on
#   the direct endpoint: BILLIE_CABLE_DATABASE_URL if set, otherwise the Active Record target with the
#   "-pooler" host suffix removed. Same role, same verify-full TLS. NOTIFY goes through the normal pool, which
#   PgBouncer supports.
# - The built-in listener thread aborts the whole process when its connection drops (abort_on_exception), and
#   Neon drops sessions on compute restarts. This one reconnects with capped backoff and LISTENs again to every
#   channel that still has subscribers. Messages sent while it is disconnected are lost, like Redis pub/sub
#   during a reconnect; a revoked session's open page then stays connected until it reconnects by itself, and
#   it carries no data because no channel streams any.
# - With no subscribers for IDLE_SECONDS it closes its session, so an instance with no open pages holds no
#   database connection and Neon can scale to zero. The next subscription opens it again.
module ActionCable
  module SubscriptionAdapter
    # config/cable.yml: adapter: billie_postgresql
    class BilliePostgresql < PostgreSQL
      IDLE_SECONDS = 60
      MAX_BACKOFF = 30

      def self.listen_url(env = ENV, db_config = ActiveRecord::Base.connection_db_config.configuration_hash)
        return env["BILLIE_CABLE_DATABASE_URL"] unless env["BILLIE_CABLE_DATABASE_URL"].to_s.empty?
        params = {host: db_config[:host], port: db_config[:port], dbname: db_config[:database], user: db_config[:username],
                  password: db_config[:password], sslmode: db_config[:sslmode], sslrootcert: db_config[:sslrootcert],
                  channel_binding: db_config[:channel_binding], connect_timeout: db_config[:connect_timeout] || 10}
        params[:host] = params[:host].to_s.sub(/-pooler(?=\.)/, "") if params[:host]
        params.compact
      end

      def with_subscriptions_connection # :nodoc:
        pg_conn = PG.connect(self.class.listen_url)
        pg_conn.exec("SET application_name = #{pg_conn.escape_identifier(identifier)}")
        yield pg_conn
      ensure
        pg_conn&.close unless pg_conn&.finished?
      end

      private

      def listener
        @listener || @server.mutex.synchronize { @listener ||= Listener.new(self, @server.event_loop, logger: @server.logger) }
      end

      class Listener < ActionCable::SubscriptionAdapter::SubscriberMap
        attr_reader :connections # test visibility: how many sessions were opened

        def initialize(adapter, event_loop, logger:, idle_seconds: IDLE_SECONDS, sleeper: ->(s) { sleep s })
          super()
          @adapter = adapter
          @event_loop = event_loop
          @logger = logger
          @idle_seconds = idle_seconds
          @sleeper = sleeper
          @queue = Queue.new
          @connections = 0
          @thread = Thread.new { run }
        end

        def shutdown
          @queue.push([:shutdown])
          @thread.join(5)
        end

        def add_channel(channel, on_success)
          @queue.push([:listen, channel, on_success])
        end

        def remove_channel(channel)
          @queue.push([:unlisten, channel])
        end

        def invoke_callback(*)
          @event_loop.post { super }
        end

        private

        def run
          backoff = 0.5
          catch(:shutdown) do
            loop do
              wait_for_demand
              begin
                @adapter.with_subscriptions_connection do |pg_conn|
                  @connections += 1
                  backoff = 0.5
                  listen_loop(pg_conn)
                end
              rescue PG::Error, IOError, SystemCallError => error
                @logger&.warn("Live update listener lost its database session (#{error.class}); retrying")
                @sleeper.call(backoff)
                backoff = [backoff * 2, MAX_BACKOFF].min
              end
            end
          end
        rescue => error
          @logger&.error("Live update listener stopped: #{error.class}")
        end

        # Blocks while nobody is subscribed, so an idle instance keeps no session open. Queued changes are applied
        # once the session exists, so a subscription is confirmed only after its LISTEN.
        def wait_for_demand
          @pending ||= []
          until channels.any?
            item = @queue.pop
            throw :shutdown if item.first == :shutdown
            @pending << item
          end
        end

        def listen_loop(pg_conn)
          listening = {}
          idle_since = nil
          loop do
            # LISTEN again to everything that still has subscribers (after a reconnect), then apply queued changes.
            (channels - listening.keys).each { |channel|
              pg_conn.exec("LISTEN #{pg_conn.escape_identifier(channel)}")
              listening[channel] = true
            }
            handle(@pending.shift, pg_conn, listening) until @pending.empty?
            handle(@queue.pop(true), pg_conn, listening) until @queue.empty?
            pg_conn.wait_for_notify(1) { |channel, _pid, message| broadcast(channel, message) }
            raise PG::ConnectionBad, "listener session closed" if pg_conn.finished? || pg_conn.status != PG::CONNECTION_OK
            if channels.empty?
              idle_since ||= monotonic
              return if monotonic - idle_since >= @idle_seconds
            else
              idle_since = nil
            end
          end
        end

        def handle(item, pg_conn, listening)
          action, channel, callback = item
          case action
          when :shutdown then throw :shutdown
          when :listen
            pg_conn.exec("LISTEN #{pg_conn.escape_identifier(channel)}") unless listening[channel]
            listening[channel] = true
            @event_loop.post(&callback) if callback
          when :unlisten
            pg_conn.exec("UNLISTEN #{pg_conn.escape_identifier(channel)}") if listening.delete(channel)
          end
        end

        def channels
          @sync.synchronize { @subscribers.keys }
        end

        def monotonic = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      end
    end
  end
end
