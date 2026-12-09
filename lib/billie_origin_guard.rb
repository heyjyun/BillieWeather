# frozen_string_literal: true

require "rack/utils"
require "ipaddr"

# Lets only the BillieWeather edge Worker (ops/cloudflare/worker.mjs) reach the Cloud Run origin directly.
#
# Off unless BILLIE_ORIGIN_AUTH_SECRET is set. When on:
# - a request without the matching x-billie-origin-auth header gets 403 (constant-time comparison; an
#   optional BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS is accepted during rotation);
# - only GET/HEAD of the container health paths (/up, and /up/schema, which names migration versions only) is exempt, because Cloud Run's startup probe calls the
#   container directly and carries no header;
# - for an authenticated request the Worker's x-billie-client-ip becomes REMOTE_ADDR and every client-supplied
#   forwarding header is dropped, so request.remote_ip (rate limits, audit) is the real client rather than a
#   Cloudflare or Google front-end address;
# - X-Forwarded-Host must be one of BILLIE_PUBLIC_HOSTS when that list is set.
# - the edge's standby headers (x-billie-standby, x-billie-epoch, x-billie-writer, x-billie-standby-age-seconds) are
#   always removed from the request and, only for an authenticated request, published as env["billie.edge"]
#   (BillieStandby reads it), so a client can never set them.
# The secret and header values are never logged.
class BillieOriginGuard
  AUTH = "HTTP_X_BILLIE_ORIGIN_AUTH"
  CLIENT_IP = "HTTP_X_BILLIE_CLIENT_IP"
  HEALTH_PATHS = %w[/up /up/schema].freeze
  MINIMUM = 32
  EDGE_HEADERS = {
    standby: "HTTP_X_BILLIE_STANDBY", epoch: "HTTP_X_BILLIE_EPOCH", writer: "HTTP_X_BILLIE_WRITER",
    age: "HTTP_X_BILLIE_STANDBY_AGE_SECONDS"
  }.freeze
  EDGE = "billie.edge"
  FORWARDING = %w[HTTP_X_FORWARDED_FOR HTTP_CLIENT_IP HTTP_X_REAL_IP HTTP_FORWARDED HTTP_TRUE_CLIENT_IP].freeze
  DENIED = [403, {"content-type" => "text/plain", "cache-control" => "no-store"}, ["Forbidden\n"]].freeze

  def initialize(app, env: ENV)
    @app = app
    @secrets = [env["BILLIE_ORIGIN_AUTH_SECRET"], env["BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS"]].map(&:to_s).reject(&:empty?)
    if @secrets.any? { |secret| secret.bytesize < MINIMUM }
      raise ArgumentError, "BILLIE_ORIGIN_AUTH_SECRET must be at least #{MINIMUM} bytes"
    end
    if env["BILLIE_ORIGIN_AUTH_SECRET"].to_s.empty? && @secrets.any?
      raise ArgumentError, "BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS needs BILLIE_ORIGIN_AUTH_SECRET"
    end
    @hosts = env["BILLIE_PUBLIC_HOSTS"].to_s.split(",").map { |host| host.strip.downcase }.reject(&:empty?)
  end

  def enabled?
    @secrets.any?
  end

  def call(env)
    edge = EDGE_HEADERS.transform_values { |name| env.delete(name).to_s.strip.downcase.presence }.compact
    env.delete(EDGE)
    return @app.call(env) unless enabled?
    return @app.call(env) if health?(env)
    return DENIED.dup unless authentic?(env.delete(AUTH).to_s)
    return DENIED.dup unless allowed_host?(env["HTTP_X_FORWARDED_HOST"])
    env[EDGE] = edge
    client = env.delete(CLIENT_IP).to_s.strip
    FORWARDING.each { |name| env.delete(name) }
    env["REMOTE_ADDR"] = client if ip?(client)
    @app.call(env)
  end

  private

  def health?(env)
    %w[GET HEAD].include?(env["REQUEST_METHOD"]) && HEALTH_PATHS.include?(env["PATH_INFO"])
  end

  def authentic?(given)
    # Check every secret so the time does not reveal which one matched.
    @secrets.map { |secret| Rack::Utils.secure_compare(secret, given) }.any?
  end

  def allowed_host?(value)
    return true if @hosts.empty?
    @hosts.include?(value.to_s.split(",").first.to_s.strip.downcase.sub(/:\d+\z/, ""))
  end

  def ip?(value)
    IPAddr.new(value)
    true
  rescue ArgumentError # includes IPAddr::Error
    false
  end
end
