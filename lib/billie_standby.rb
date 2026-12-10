# frozen_string_literal: true

require "json"

# Read-only standby and fenced cloud writes (docs/campaigns/local-first-production/APP_CHANGES.md).
#
# Rack middleware, placed right behind BillieOriginGuard. The edge Worker tells Cloud Run what it may do with
# `x-billie-standby: readonly | write` (+ `x-billie-epoch`, `x-billie-standby-age-seconds`); BillieOriginGuard
# publishes those headers in env["billie.edge"] only for a request that proved the origin secret, so a browser can
# never put the app into (or out of) read-only mode.
#
#   readonly    BILLIE_STANDBY_MODE=readonly, or edge header `readonly` (a trusted one), or
#               BILLIE_STANDBY_ROLE=standby without a trusted `write` header carrying a valid epoch.
#   write       edge header `write` + epoch: normal behaviour, but every write transaction is fenced in Neon
#               (BillieWriteFence). Without BILLIE_STANDBY_ROLE=standby, plain requests stay writable.
#   normal      everything else (local Production, Development, today's Cloud Run).
#
# Read-only means: POST/PUT/PATCH/DELETE (anything except GET, HEAD, OPTIONS) and WebSocket upgrades are refused
# with 503 + Retry-After and a JSON {error:"standby_readonly"} (a small HTML page for browsers); everything else
# runs inside ActiveRecord.while_preventing_writes, so a GET that tries to write fails (ReadOnlyError, mapped to
# 503) instead of changing data; HTML layouts show the stale-data banner (shared/_billie_standby_banner).
class BillieStandby
  EDGE = "billie.edge"
  STATE = "billie.standby"
  SAFE = %w[GET HEAD OPTIONS].freeze
  RETRY_AFTER = 300
  MAX_AGE = 366 * 24 * 3600
  API_PATH = %r{\A/(?:api|v1)/}

  State = Struct.new(:mode, :age, :epoch, keyword_init: true) do
    def readonly? = mode == :readonly

    def minutes
      age && [(age / 60.0).ceil, 1].max
    end

    def message
      freshness = minutes ? "data may be up to #{minutes} #{(minutes == 1) ? "minute" : "minutes"} old" : "data may be out of date"
      "BillieWeather is running on its standby copy; #{freshness}; changes are paused."
    end
  end

  # ENV-wide read-only (a process that must never write: standby copy, maintenance).
  def self.env_readonly?(env = ENV) = env["BILLIE_STANDBY_MODE"].to_s.strip.downcase == "readonly"

  def self.standby_role?(env = ENV) = env["BILLIE_STANDBY_ROLE"].to_s.strip.downcase == "standby"

  def self.parse_age(value)
    text = value.to_s.strip
    text.match?(/\A\d{1,9}\z/) ? [text.to_i, MAX_AGE].min : nil
  end

  # Mode of one request. `edge` is env["billie.edge"] (trusted headers or nil).
  def self.state_for(edge, process_env = ENV)
    edge ||= {}
    age = parse_age(edge[:age])
    epoch = BillieWriteFence.parse_epoch(edge[:epoch])
    mode = if env_readonly?(process_env) || edge[:standby] == "readonly"
      :readonly
    elsif edge[:standby] == "write"
      epoch ? :write : :readonly # a write grant without an epoch cannot be fenced
    elsif standby_role?(process_env)
      :readonly
    else
      :normal
    end
    State.new(mode: mode, age: age, epoch: epoch)
  end

  # Threads that write on their own (FX synchronizer, valuation review) check this.
  def self.background_writes_allowed?(process_env = ENV)
    !env_readonly?(process_env) && !standby_role?(process_env)
  end

  # state used by views/controllers
  def self.of(request_env) = request_env[STATE]

  def initialize(app, process_env: ENV)
    @app = app
    @process_env = process_env
  end

  def call(env)
    state = self.class.state_for(env[EDGE], @process_env)
    env[STATE] = state
    return @app.call(env) if state.mode == :normal
    return write(env, state) if state.mode == :write
    return refuse(env, state) unless SAFE.include?(env["REQUEST_METHOD"]) && !websocket?(env)

    # Two layers: Active Record refuses writes, and every transaction is READ ONLY at the database.
    scope = READONLY_SCOPE
    status, headers, body = scope.call { @app.call(env) }
    [status, headers, ScopedBody.new(body, scope)]
  rescue BillieWriteFence::Fenced
    refuse(env, state, error: "write_fenced", message: "Changes are paused while Production ownership moves. Try again in a few minutes.")
  rescue ActiveRecord::ReadOnlyError
    refuse(env, state)
  rescue ActiveRecord::StatementInvalid => error
    raise unless error.cause.is_a?(PG::ReadOnlySqlTransaction)
    refuse(env, state)
  end

  READONLY_SCOPE = ->(&block) { BillieWriteFence.with_readonly { ActiveRecord::Base.while_preventing_writes(&block) } }

  private

  # Every method runs with the epoch, GET included: a GET that writes (session touch, an OAuth callback, an e-mail
  # confirmation link) is fenced like a POST. A GET that only reads opens no transaction and pays nothing.
  def write(env, state)
    scope = ->(&block) { BillieWriteFence.with_epoch(state.epoch, &block) }
    status, headers, body = scope.call { @app.call(env) }
    [status, headers, ScopedBody.new(body, scope)]
  end

  # A lazily enumerated body (Billie Command's server-sent events) does its work after @app.call has returned,
  # when the request's scope above (the fence epoch in write mode, the read-only flags in read-only mode) is already
  # gone; its writes would then skip the fence. The server enumerates and closes the body on this same thread, so
  # the scope is re-established around each, call, to_ary and close.
  class ScopedBody
    def initialize(body, scope)
      @body = body
      @scope = scope
    end

    def each(&block) = @scope.call { @body.each(&block) }

    # Rack 3 streaming body.
    def call(stream) = @scope.call { @body.call(stream) }

    def close
      @scope.call { @body.close } if @body.respond_to?(:close)
    end

    def to_ary = @scope.call { @body.to_ary }
    def to_path = @body.to_path

    def respond_to?(name, include_all = false)
      case name.to_sym
      when :to_ary, :to_path, :call, :each then @body.respond_to?(name, include_all)
      else super
      end
    end
  end
  FencedBody = ScopedBody # the name used before read-only bodies were scoped too

  def websocket?(env) = env["HTTP_UPGRADE"].to_s.casecmp?("websocket")

  def self.api_request?(env)
    env["PATH_INFO"].to_s.match?(API_PATH) || env["HTTP_ACCEPT"].to_s.include?("json") ||
      env["CONTENT_TYPE"].to_s.include?("json") || env["HTTP_X_REQUESTED_WITH"].to_s == "XMLHttpRequest"
  end

  def refuse(env, state, error: "standby_readonly", message: nil)
    self.class.refusal(env, state, error: error, message: message)
  end

  # [status, headers, body parts] of the 503 "paused" answer; shared with ApplicationController#rescue_from.
  def self.refusal(env, state, error: "standby_readonly", message: nil)
    message ||= state&.message || State.new(mode: :readonly).message
    headers = {"retry-after" => RETRY_AFTER.to_s, "cache-control" => "no-store"}
    if api_request?(env)
      body = {error: error, message: message, retry_after: RETRY_AFTER}.to_json
      [503, headers.merge("content-type" => "application/json"), [body]]
    else
      page = "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>BillieWeather</title>" \
        "<body style=\"font:16px system-ui;max-width:36em;margin:4em auto;padding:0 1em\">" \
        "<h1>Changes are paused</h1><p>#{Rack::Utils.escape_html(message)}</p></body></html>"
      [503, headers.merge("content-type" => "text/html; charset=utf-8"), [page]]
    end
  end
end
