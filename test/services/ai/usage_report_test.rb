require "test_helper"

# Internal usage reporting (Ai::UsageReport): totals, per person and tenant, by feature, model and day,
# and failures by code. Synthetic events only.
class Ai::UsageReportTest < ActiveSupport::TestCase
  setup do
    @alice = create(:onboarded_user)
    @bob = create(:onboarded_user)
    event = ->(user, **attributes) do
      Ai::UsageEvent.create!({user: user, route: "managed", provider: "gemini", model: "gemini-3.8-flash", task: "chat", status: "ok",
                              input_tokens: 100, output_tokens: 50, cost_micros: 300, accounted_cost_micros: 300, duration_ms: 800, runtime_environment: "test"}.merge(attributes))
    end
    event.call(@alice)
    event.call(@alice, task: "agent", input_tokens: 400, output_tokens: 100, cost_micros: 1350, accounted_cost_micros: 1350, duration_ms: 1200)
    event.call(@bob, status: "error", error_code: "timeout", input_tokens: 0, output_tokens: 0, cost_micros: 0, accounted_cost_micros: nil)
    event.call(@bob, status: "blocked", error_code: "blocked_by_policy", input_tokens: 0, output_tokens: 0, cost_micros: 0, accounted_cost_micros: nil)
    event.call(@bob, status: "reserved", input_tokens: 9, output_tokens: 9)
    event.call(@bob, runtime_environment: "production")
  end

  test "aggregates requests, tokens, cost, latency and outcomes for one environment" do
    report = Ai::UsageReport.new(environment: "test")
    totals = report.totals
    assert_equal [4, 2, 1, 1], [totals.requests, totals.ok, totals.errors, totals.blocked], "reservations are not counted"
    assert_equal [500, 150, 1650], [totals.input_tokens, totals.output_tokens, totals.estimated_cost_micros]
    assert_equal({"chat" => 3, "agent" => 1}, report.by_feature.to_h { |row| [row.key, row.requests] })
    assert_equal ["gemini / gemini-3.8-flash"], report.by_model.map(&:key)
    assert_equal [Time.current.utc.to_date.iso8601], report.by_day.map(&:key)
    assert_equal [{status: "blocked", code: "blocked_by_policy", count: 1}, {status: "error", code: "timeout", count: 1}],
      report.errors_by_code.sort_by { |row| row[:status] }
  end

  test "per person, with email and tenant, never mixing people" do
    rows = Ai::UsageReport.new(environment: "test").by_user.index_by { |entry| entry[:user_id] }
    assert_equal 2, rows.fetch(@alice.id)[:row].requests
    assert_equal 1650, rows.fetch(@alice.id)[:row].estimated_cost_micros
    assert_equal @alice.email, rows.fetch(@alice.id)[:email]
    assert_equal 2, rows.fetch(@bob.id)[:row].requests
    assert_equal 0, rows.fetch(@bob.id)[:row].estimated_cost_micros
    json = Ai::UsageReport.new(environment: "test").as_json
    refute_includes JSON.generate(json), "content", "no prompt or answer text"
  end
end
