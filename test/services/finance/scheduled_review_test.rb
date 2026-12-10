require "test_helper"

class Finance::ScheduledReviewTest < ActiveSupport::TestCase
  test "the last complete local period is computed once, opt-in only, and erased with the book" do
    user = create(:onboarded_user, time_zone: "Central Time (US & Canada)")
    now = Time.utc(2026, 11, 2, 4)
    assert_nil Finance::ScheduledReview.refresh(user, now: now)
    preference = user.create_ai_preference!(review_cadence: "daily")
    statement = user.finance_statements.create!(filename: "synthetic.csv", transaction_count: 1, currency: "USD", sha256: "f" * 64)
    user.finance_transactions.create!(statement: statement, description: "SYNTHETIC", amount: "-20", booked_on: Date.new(2026, 10, 31))
    first = Finance::ScheduledReview.refresh(user, now: now)
    assert_equal ["2026-10-31", "2026-10-31", 1], first.values_at("from", "to", "transaction_count")
    assert_equal 20, first["expenses"].to_d
    stamp = preference.reload.updated_at
    assert_equal first, Finance::ScheduledReview.refresh(user, now: now + 10.minutes)
    assert_equal stamp, preference.reload.updated_at
    preference.update!(review_cadence: "monthly")
    assert_equal "2026-10-01", Finance::ScheduledReview.refresh(user, now: now)["from"]
    assert_empty user.ai_usage_events
    Finance::DataDeletion.call(user: user)
    assert_nil preference.reload.last_review
    assert_nil Finance::ScheduledReview.refresh(user, now: now)
  end

  test "a view whose stored review is current takes no row lock; only a new period locks to write" do
    user = create(:onboarded_user, time_zone: "Central Time (US & Canada)")
    now = Time.utc(2026, 11, 2, 4)
    user.create_ai_preference!(review_cadence: "daily")
    locks = ->(&block) {
      sql = []
      callback = ->(*, payload) { sql << payload[:sql] if payload[:sql].to_s.include?("FOR UPDATE") }
      ActiveSupport::Notifications.subscribed(callback, "sql.active_record", &block)
      sql.size
    }
    first = nil
    assert_operator locks.call { first = Finance::ScheduledReview.refresh(user, now: now) }, :>, 0
    assert_equal "2026-10-31", first["to"]
    assert_equal 0, locks.call { assert_equal first, Finance::ScheduledReview.refresh(user, now: now + 1.hour) }
    # The next local day is a new period: it is computed and written under the lock.
    second = nil
    assert_operator locks.call { second = Finance::ScheduledReview.refresh(user, now: now + 1.day) }, :>, 0
    assert_equal "2026-11-01", second["to"]
  end

  test "a cadence change made while the snapshot was computed is honored when writing" do
    user = create(:onboarded_user, time_zone: "Central Time (US & Canada)")
    preference = user.create_ai_preference!(review_cadence: "daily")
    original = Finance::Snapshot.instance_method(:to_h)
    changed = false
    Finance::Snapshot.define_method(:to_h) do
      Ai::Preference.where(id: preference.id).update_all(review_cadence: "monthly") unless changed
      changed = true
      original.bind_call(self)
    end
    review = Finance::ScheduledReview.refresh(user, now: Time.utc(2026, 11, 2, 4))
    assert_equal ["monthly", "2026-10-01", "2026-10-31"], review.values_at("cadence", "from", "to")
    assert_equal review, preference.reload.last_review
  ensure
    Finance::Snapshot.define_method(:to_h, original) if original
  end
end
