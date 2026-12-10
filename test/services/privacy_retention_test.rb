require "test_helper"
require_relative "../support/billie_method_stub"

class PrivacyRetentionTest < ActiveSupport::TestCase
  include BillieMethodStub

  def usage_event(user, at)
    user.ai_usage_events.create!(route: "managed", provider: "baie", task: "chat",
      status: "ok", cost_micros: 700, created_at: at)
  end

  test "purges expired AI metadata, preserves learned records and expires each sign-in IP independently after five years" do
    now = Time.utc(2026, 11, 30, 12)
    user = create(:onboarded_user)
    user.update_columns(current_sign_in_ip: "192.0.2.1", current_sign_in_at: now - 5.years,
      last_sign_in_ip: "192.0.2.2", last_sign_in_at: now - 5.years - 1.second)
    other = create(:onboarded_user)
    other.update_columns(current_sign_in_ip: "192.0.2.3", current_sign_in_at: nil,
      last_sign_in_ip: "192.0.2.4", last_sign_in_at: now)
    old = usage_event(user, now - 90.days - 1.second)
    fresh = usage_event(user, now - 90.days)
    account = Finance::BankAccount.create!(user: user, identity_key: "b" * 64, bank_name: "Synthetic Bank",
      name: "Checking", currency: "USD", last4: "1234", kind: "cash")
    entry = Finance::Transaction.create!(user: user, bank_account: account, entry_origin: "manual", kind: "expense",
      amount: "-10.00", booked_on: now.to_date, description: "Synthetic purchase", category: "Food & dining", category_source: "user")
    category = Finance::Category.for_user(user).find_by!(category_kind: "expense")
    outcome = Finance::ClassificationOutcome.create!(user_id: user.id, entry_id: entry.id, usage_event_id: old.id,
      predicted_category_id: category.id)
    revision = Finance::KnowledgeRevision.create!(user: user, version: 1, match_key: "pattern/net_outflow",
      state: "active", source: "evaluation", origin_usage_event_id: old.id, expires_at: now + 90.days)
    run = Finance::LearningScope.for_user(user).runs.create!(id: SecureRandom.uuid, request_id: SecureRandom.uuid,
      source: "cloud", status: "succeeded", from_cursor: 0, to_cursor: 1, started_at: now, heartbeat_at: now, usage_event_id: old.id, cost_micros: 700)

    assert_equal({ai_usage_events_removed: 1, login_events_removed: 0, login_event_ips_cleared: 0,
      login_history_access_events_removed: 0, current_sign_in_ips_cleared: 1, last_sign_in_ips_cleared: 1},
      PrivacyRetention.call(now: now, env: {}))
    refute Ai::UsageEvent.exists?(old.id)
    refute Finance::ClassificationOutcome.exists?(outcome.id)
    assert_equal BigDecimal("-10.00"), entry.reload.amount
    assert Ai::UsageEvent.exists?(fresh.id)
    assert_nil revision.reload.origin_usage_event_id
    assert_nil run.reload.usage_event_id
    assert_equal 700, run.cost_micros
    assert_nil user.reload.last_sign_in_ip
    assert_equal now - 5.years - 1.second, user.last_sign_in_at
    assert_equal "192.0.2.1", user.current_sign_in_ip.to_s
    assert_nil other.reload.current_sign_in_ip
    assert_equal "192.0.2.4", other.last_sign_in_ip.to_s
    assert PrivacyRetention.call(now: now, env: {}).values.all?(&:zero?)
  end

  test "sign-in IPs from a month ago are kept (the former 30-day cleanup is gone)" do
    now = Time.utc(2026, 11, 30, 12)
    user = create(:onboarded_user)
    user.update_columns(current_sign_in_ip: "192.0.2.7", current_sign_in_at: now - 31.days,
      last_sign_in_ip: "2001:db8::7", last_sign_in_at: now - 400.days)
    PrivacyRetention.call(now: now, env: {})
    assert_equal ["192.0.2.7", "2001:db8::7"], [user.reload.current_sign_in_ip.to_s, user.last_sign_in_ip.to_s]
  end

  test "account deletion also removes recent AI usage without waiting for the sweep" do
    password = "Synthetic-Beta-Account-99"
    user = create(:onboarded_user, password: password, password_confirmation: password)
    event = usage_event(user, Time.current)
    assert AccountDeletion.new(user, password: password, confirmation: user.email).call
    refute Ai::UsageEvent.exists?(event.id)
  end

  test "one account's database error does not stop the others; the run then fails so the scheduler retries" do
    now = Time.utc(2026, 11, 30, 12)
    failing, healthy = create(:onboarded_user), create(:onboarded_user)
    failing_event = usage_event(failing, now - 91.days)
    healthy_event = usage_event(healthy, now - 91.days)
    original = Finance::KnowledgeRevision.method(:where)
    calls = 0
    where = ->(*args, **kwargs) {
      calls += 1
      raise ActiveRecord::StatementInvalid, "synthetic failure" if calls == 1
      original.call(*args, **kwargs)
    }
    logs = StringIO.new
    previous_logger = Rails.logger
    Rails.logger = ActiveSupport::Logger.new(logs)
    error = stub_method(Finance::KnowledgeRevision, :where, where) do
      assert_raises(PrivacyRetention::PartialFailure) { PrivacyRetention.call(now: now, env: {}) }
    end
    assert_equal 1, error.failures
    assert_equal 1, error.result[:ai_usage_events_removed]
    first, second = [failing, healthy].sort_by(&:id)
    assert Ai::UsageEvent.exists?(user_id: first.id), "the failed account's cleanup rolled back"
    refute Ai::UsageEvent.exists?(user_id: second.id), "the next account was still cleaned up"
    assert_includes logs.string, "[privacy_retention] user #{first.id} failed: ActiveRecord::StatementInvalid"
    refute_includes logs.string, first.email
    # The retry finishes the job.
    assert_equal 1, PrivacyRetention.call(now: now, env: {})[:ai_usage_events_removed]
    refute Ai::UsageEvent.exists?(id: [failing_event.id, healthy_event.id])
  ensure
    Rails.logger = previous_logger if previous_logger
  end
end
