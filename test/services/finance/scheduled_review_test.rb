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
end
