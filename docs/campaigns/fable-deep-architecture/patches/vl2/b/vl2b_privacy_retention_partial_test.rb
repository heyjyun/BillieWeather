require "test_helper"
require_relative "../support/billie_method_stub"

# VL2-b adversarial: row 27. A failure after the first write inside one account's savepoint must leave nothing
# half-done for that account; a non-ActiveRecord error behaviour is recorded.
class Vl2bPrivacyRetentionPartialTest < ActiveSupport::TestCase
  include BillieMethodStub

  def usage_event(user, at) = user.ai_usage_events.create!(route: "managed", provider: "baie", task: "chat", status: "ok", cost_micros: 700, created_at: at)

  setup do
    @now = Time.utc(2026, 11, 30, 12)
    @a, @b = [create(:onboarded_user), create(:onboarded_user)].sort_by(&:id)
    @ea = usage_event(@a, @now - 91.days)
    @eb = usage_event(@b, @now - 91.days)
    @rev = Finance::KnowledgeRevision.create!(user: @a, version: 1, match_key: "pattern/net_outflow",
      state: "active", source: "evaluation", origin_usage_event_id: @ea.id, expires_at: @now + 90.days)
  end

  test "failure at the second write rolls back the first write of that account only" do
    original = Finance::LearningRun.method(:where)
    calls = 0
    where = ->(*a, **k) { (calls += 1) == 1 ? raise(ActiveRecord::StatementInvalid, "synthetic") : original.call(*a, **k) }
    error = stub_method(Finance::LearningRun, :where, where) do
      assert_raises(PrivacyRetention::PartialFailure) { PrivacyRetention.call(now: @now, env: {}) }
    end
    assert_equal 1, error.failures
    assert_equal @ea.id, @rev.reload.origin_usage_event_id, "the first account's KnowledgeRevision unlink was rolled back"
    assert Ai::UsageEvent.exists?(@ea.id)
    refute Ai::UsageEvent.exists?(@eb.id)
  end

  test "a non-ActiveRecord error (e.g. NoMethodError, Timeout) in one account" do
    original = Finance::LearningRun.method(:where)
    calls = 0
    where = ->(*a, **k) { (calls += 1) == 1 ? raise(Timeout::Error, "synthetic") : original.call(*a, **k) }
    outcome = stub_method(Finance::LearningRun, :where, where) do
      PrivacyRetention.call(now: @now, env: {})
    rescue => e
      e
    end
    puts "non-AR error outcome: #{outcome.class}; second account cleaned=#{!Ai::UsageEvent.exists?(@eb.id)}"
    assert_equal @ea.id, @rev.reload.origin_usage_event_id
  end
end
