require "test_helper"

# PWA-046: which occurrences of a recurring rule the forecast still expects. An occurrence is one
# (rule, date); a stored transaction carrying it (posted or linked, live or trashed) handles it for good,
# and a past date that was never posted is not counted once per elapsed period. Synthetic data only.
class Finance::RecurringForecastOccurrencesTest < ActiveSupport::TestCase
  TODAY = Date.new(2026, 12, 9)

  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "10000")
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
  end

  def rule(method, start_on:, frequency: "monthly", amount: "1000", end_on: nil)
    Finance::RecurringRule.create!(user: @user, name: "Rent", frequency: frequency, interval: 1, start_on: start_on, end_on: end_on,
      template: {"kind" => "expense", "amount" => amount, "account_id" => @account.id.to_s, "recording_method" => method})
  end

  def bank_row(amount, date)
    Finance::Transaction.create!(user: @user, bank_account: @account, booked_on: date, description: "LANDLORD LLC",
      amount: amount, category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "manual")
  end

  def post(rule, date)
    Finance::Ledger.new(@user).create(kind: "expense", amount: rule.template["amount"], account_id: @account.id, booked_on: date,
      description: "Rent", actor: "recurring", origin: "recurring", recurring: [rule, date])
  end

  def occurrences = Finance::RecurringForecastOccurrences.new(@user, today: TODAY)

  test "forecast_only: past occurrences have expired, only future ones are expected" do
    r = rule("forecast_only", start_on: Date.new(2026, 1, 1))
    assert_equal 12, r.due_dates(TODAY).size, "next_on never advances: the rule itself still lists every past date"
    assert_empty occurrences.due(r)
    assert_equal [Date.new(2027, 1, 1)], occurrences.dates(r, through: TODAY + 30)
  end

  test "forecast_only: an occurrence due today is expected once, unless a real payment is already in the ledger" do
    r = rule("forecast_only", start_on: Date.new(2026, 1, 9))
    assert_equal [TODAY], occurrences.due(r)
    bank_row("-1000", TODAY - 1)
    assert_empty occurrences.due(r)
  end

  test "confirm_before_recording: one obligation waits, not one per elapsed period" do
    r = rule("confirm_before_recording", start_on: Date.new(2026, 1, 1))
    assert_equal [Date.new(2026, 12, 1)], occurrences.due(r)
    assert_equal [Date.new(2026, 12, 1), Date.new(2027, 1, 1)], occurrences.dates(r, through: TODAY + 30)
  end

  test "confirm_before_recording: a real payment near the date, or the confirmation itself, settles it" do
    paid = rule("confirm_before_recording", start_on: Date.new(2026, 1, 1))
    bank_row("-1000", Date.new(2026, 12, 2))
    assert_empty occurrences.due(paid)

    confirmed = rule("confirm_before_recording", start_on: Date.new(2026, 1, 1), amount: "700")
    assert_equal [Date.new(2026, 12, 1)], occurrences.due(confirmed)
    post(confirmed, Date.new(2026, 12, 1))
    assert_empty occurrences.due(confirmed)
  end

  test "a posted occurrence stays handled after its entry is moved to the trash" do
    r = rule("auto_record", start_on: Date.new(2026, 12, 1))
    assert_equal [Date.new(2026, 12, 1)], occurrences.due(r)
    entry = post(r, Date.new(2026, 12, 1))
    Finance::Ledger.new(@user).delete(Array(entry).first)
    assert Finance::Transaction.where(user_id: @user.id, recurring_rule_id: r.id).where.not(deleted_at: nil).exists?
    assert occurrences.handled?(r, Date.new(2026, 12, 1))
    assert_empty occurrences.due(r), "trashed is not unposted: it is neither posted nor forecast again"
  end

  test "auto_record: every due date not yet posted is expected (the poster will post each)" do
    r = rule("auto_record", start_on: Date.new(2026, 10, 1))
    post(r, Date.new(2026, 10, 1))
    assert_equal [Date.new(2026, 11, 1), Date.new(2026, 12, 1)], occurrences.due(r)
  end

  test "smart_match: a due date with a real candidate is already in the balance; one without is expected" do
    r = rule("smart_match", start_on: Date.new(2026, 11, 1))
    bank_row("-1000", Date.new(2026, 11, 2))
    assert_equal [Date.new(2026, 12, 1)], occurrences.due(r)
  end

  test "an occurrence linked to a real transaction by the matcher is handled" do
    r = rule("smart_match", start_on: Date.new(2026, 12, 1))
    row = bank_row("-1000", Date.new(2026, 12, 1))
    assert Finance::RecurringMatcher.new(@user).link!(r, Date.new(2026, 12, 1), row)
    assert occurrences.handled?(r, Date.new(2026, 12, 1))
    assert_empty occurrences.due(r)
  end

  test "latest_due is found for a rule far older than RecurringRule#due_dates' 120-date window, and respects next_on and end_on" do
    daily = rule("forecast_only", start_on: TODAY - 400, frequency: "daily")
    refute_includes daily.due_dates(TODAY), TODAY
    assert_equal TODAY, occurrences.latest_due(daily)

    skipped = rule("confirm_before_recording", start_on: Date.new(2026, 1, 1))
    skipped.update_columns(next_on: Date.new(2027, 1, 1))
    assert_nil occurrences.latest_due(skipped)
    assert_empty occurrences.due(skipped)

    ended = rule("confirm_before_recording", start_on: Date.new(2026, 1, 31), end_on: Date.new(2026, 6, 30))
    assert_equal Date.new(2026, 6, 30), occurrences.latest_due(ended)
    assert_equal Date.new(2026, 2, 28), Finance::RecurringForecastOccurrences.new(@user, today: Date.new(2026, 3, 1)).latest_due(ended)
  end

  test "a paused rule expects nothing" do
    r = rule("auto_record", start_on: Date.new(2026, 12, 1))
    r.update!(paused: true)
    assert_empty occurrences.dates(r, through: TODAY + 60)
  end
end
