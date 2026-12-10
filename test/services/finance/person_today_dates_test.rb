require "test_helper"

# PWA-039 (audit A04b-05): person-facing finance dates must use User#finance_today (America/Chicago by default),
# not the server's UTC Date.current, which turns over at 18:00/19:00 Chicago time. Each case freezes time shortly
# after UTC midnight, when the person's local day (and month, and year) has not yet turned over.
class Finance::PersonTodayDatesTest < ActiveSupport::TestCase
  # 2026-12-31 18:30 CST, already 2027-01-01 in UTC.
  NEW_YEAR_EVE = Time.utc(2027, 1, 1, 0, 30)
  # 2026-03-31 19:30 CDT, already 2026-04-01 in UTC.
  MONTH_END_EVENING = Time.utc(2026, 4, 1, 0, 30)

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @user.update_columns(time_zone: "America/Chicago")
  end

  test "a budget draft preview measures the person's current period, not the UTC one" do
    travel_to NEW_YEAR_EVE do
      assert_equal Date.new(2026, 12, 31), @user.finance_today
      plan = {"name" => "Year plan", "purpose" => "general", "method" => "envelope", "period" => "year", "currency" => "USD", "scope" => "",
              "amount" => "1000", "lines" => [{"label" => "Food", "amount" => "600", "category" => "Food & dining"}]}
      result = Finance::BudgetDrafts.new(@user).propose(plan)
      assert result.ok, result.errors.inspect
      assert_equal "2026-01-01", result.preview[:from]
      assert_equal "2026-12-31", result.preview[:to]
    end
  end

  test "insight pattern observation treats the person's current month as incomplete" do
    key = Finance::InsightPatterns::KEYS.first
    travel_to MONTH_END_EVENING do
      # Locally it is still March, so the last two complete months are January and February.
      data = {missing_valuations: 0, monthly: [
        {month: Date.new(2026, 1, 1), net: -1, expenses: 1}, {month: Date.new(2026, 2, 1), net: -2, expenses: 2}
      ]}
      @user.with_lock { Finance::InsightPatterns.observe(@user, data, proposal: key, tier: "S2") }
      head = Finance::Knowledge.head(@user, key)
      assert head, "February must count as the latest complete month"
      assert_equal "shadow", head.state
      assert_equal [202602], head.evidence
    end
  end

  test "insight evaluation snapshots end at the person's last complete month" do
    windows = []
    fake = Struct.new(:data) { def to_h = data }
    stub_new = ->(user:, start_date:, end_date:) { windows << [start_date, end_date]; fake.new({missing_valuations: 1, monthly: []}) }
    travel_to MONTH_END_EVENING do
      Finance::Snapshot.stub(:new, stub_new) do
        Finance::LearningOrchestrator.evaluate_book(@user, Struct.new(:candidates).new([]), {"pattern" => Finance::InsightPatterns::KEYS.first})
      end
    end
    assert_equal [[Date.new(2026, 1, 1), Date.new(2026, 2, 28)]], windows
  end
end

class Finance::PersonTodayOverviewInsightTest < ActiveSupport::TestCase
  test "the overview insight date falls back to the finance default zone when the person has no time zone" do
    user = create(:onboarded_user, usage_region: "US")
    user.update_columns(time_zone: nil)
    profile = user.finance_profile || user.create_finance_profile!(currency: "USD")
    Finance::Insight.create!(user: user, kind: "general", source: "openai", generated_at: Time.utc(2026, 4, 1, 0, 30), content: {"summary" => "Synthetic summary"})
    period = Struct.new(:filtered?).new(false)
    data = Finance::OverviewData.new(user: user, profile: profile, accounts: [], account: nil, currency: profile.currency, period: period, today: Date.new(2026, 4, 1))
    assert_equal Date.new(2026, 3, 31), data.send(:insight)[:date]
  end
end
