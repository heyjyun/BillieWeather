# Needs no database: bundle exec ruby -Itest test/lib/billie_origin_guard_test.rb (also runs under bin/rails test).
require "minitest/autorun" unless defined?(Rails)
require "rack"
require "rack/mock"
require "action_dispatch"
require_relative "../../lib/billie_origin_guard"

class BillieOriginGuardTest < Minitest::Test
  SECRET = "a" * 48
  OLD = "b" * 48
  APP = ->(env) { [200, {}, [[env["REMOTE_ADDR"], ActionDispatch::Request.new(env).remote_ip, env["HTTP_X_FORWARDED_FOR"].to_s].join("|")]] }

  def guard(env = {}) = BillieOriginGuard.new(APP, env: {"BILLIE_ORIGIN_AUTH_SECRET" => SECRET}.merge(env))

  def call(app, path = "/dashboard", method: "GET", headers: {})
    env = Rack::MockRequest.env_for("https://billie-prod-rails-1.us-east5.run.app#{path}", :method => method, "REMOTE_ADDR" => "169.254.1.1")
    headers.each { |name, value| env["HTTP_#{name.upcase.tr("-", "_")}"] = value }
    status, _headers, body = app.call(env)
    [status, body.join]
  end

  def edge(extra = {}) = {"x-billie-origin-auth" => SECRET, "x-billie-client-ip" => "203.0.113.9", "x-forwarded-host" => "api.billieweather.com"}.merge(extra)

  def test_disabled_without_a_secret_passes_everything
    app = BillieOriginGuard.new(APP, env: {})
    refute app.enabled?
    assert_equal 200, call(app).first
  end

  def test_refuses_weak_or_orphaned_secrets
    assert_raises(ArgumentError) { BillieOriginGuard.new(APP, env: {"BILLIE_ORIGIN_AUTH_SECRET" => "short"}) }
    assert_raises(ArgumentError) { BillieOriginGuard.new(APP, env: {"BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS" => OLD}) }
  end

  def test_direct_requests_without_or_with_a_wrong_header_are_forbidden
    assert_equal 403, call(guard).first
    assert_equal 403, call(guard, headers: edge("x-billie-origin-auth" => "a" * 47)).first
    assert_equal 403, call(guard, headers: edge("x-billie-origin-auth" => "")).first
    assert_equal 403, call(guard, "/cable", headers: {"upgrade" => "websocket"}).first
  end

  def test_only_get_or_head_of_the_health_path_is_exempt
    assert_equal 200, call(guard, "/up").first
    assert_equal 200, call(guard, "/up/schema").first
    assert_equal 200, call(guard, "/up", method: "HEAD").first
    assert_equal 403, call(guard, "/up", method: "POST").first
    assert_equal 403, call(guard, "/up/extra").first
    assert_equal 403, call(guard, "/health").first
  end

  def test_edge_requests_use_the_worker_client_ip_and_drop_spoofed_forwarding
    status, body = call(guard, headers: edge("x-forwarded-for" => "6.6.6.6, 35.191.0.1", "client-ip" => "7.7.7.7"))
    assert_equal 200, status
    assert_equal "203.0.113.9|203.0.113.9|", body
  end

  def test_an_invalid_client_ip_keeps_the_socket_address
    _status, body = call(guard, headers: edge("x-billie-client-ip" => "not-an-ip"))
    assert_equal "169.254.1.1|169.254.1.1|", body
  end

  def test_previous_secret_is_accepted_during_rotation
    app = guard("BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS" => OLD)
    assert_equal 200, call(app, headers: edge("x-billie-origin-auth" => OLD)).first
    assert_equal 200, call(app, headers: edge).first
  end

  def test_public_host_allowlist
    app = guard("BILLIE_PUBLIC_HOSTS" => "api.billieweather.com")
    assert_equal 200, call(app, headers: edge("x-forwarded-host" => "API.billieweather.com:443")).first
    assert_equal 403, call(app, headers: edge("x-forwarded-host" => "evil.example")).first
    assert_equal 403, call(app, headers: edge.except("x-forwarded-host")).first
  end

  def test_standby_headers_are_published_only_for_an_authenticated_request_and_never_reach_the_app
    seen = []
    probe = lambda do |env|
      seen << [env["billie.edge"], env.keys.grep(/BILLIE_(STANDBY|EPOCH|WRITER)/)]
      [200, {}, ["ok"]]
    end
    headers = {"x-billie-standby" => "Readonly", "x-billie-epoch" => "9", "x-billie-writer" => "cloud", "x-billie-standby-age-seconds" => "30"}
    call(BillieOriginGuard.new(probe, env: {"BILLIE_ORIGIN_AUTH_SECRET" => SECRET}), headers: edge(headers))
    assert_equal [{standby: "readonly", epoch: "9", writer: "cloud", age: "30"}, []], seen.last
    # Forbidden request: the app never runs. No secret configured: headers are dropped, nothing is published.
    call(BillieOriginGuard.new(probe, env: {}), headers: headers)
    assert_equal [nil, []], seen.last
    assert_equal 2, seen.size
  end
end
