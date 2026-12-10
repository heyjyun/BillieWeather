require "test_helper"

# PWA-051 (audit A04c-06): due_dates enumerated every occurrence from start_on with a 5000-occurrence cap and only
# then kept those on/after next_on, so an old daily rule (start_on more than ~13.7 years back) returned no due dates.
# Enumeration now starts at next_on; the anchor (start_on) and the dates produced must be exactly as before.
class Finance::RecurringRuleDueDatesTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
  end

  def rule(start_on:, frequency:, interval: 1, next_on: nil, end_on: nil)
    @user.finance_recurring_rules.create!(name: "R", frequency: frequency, interval: interval, start_on: start_on,
      next_on: next_on, end_on: end_on, template: {"kind" => "expense", "amount" => "1.00"})
  end

  # The previous algorithm without its cap: the reference the new enumeration must equal.
  def reference(rule, today)
    last = [today, rule.end_on].compact.min
    from = rule.next_on || rule.start_on
    Finance::Domain.occurrences(rule.start_on, last, rule.frequency, rule.interval, 1_000_000).select { |date| date >= from }.first(120)
  end

  test "an old daily rule still returns the dates due since next_on" do
    today = Date.new(2026, 12, 10)
    r = rule(start_on: today - 6000, frequency: "daily", next_on: today - 2)
    assert_equal [today - 2, today - 1, today], r.due_dates(today)
  end

  test "an old weekly rule with an interval keeps its anchor" do
    today = Date.new(2026, 12, 10)
    start = Date.new(1900, 1, 3)
    r = rule(start_on: start, frequency: "weekly", interval: 2, next_on: today - 30)
    assert_equal reference(r, today), r.due_dates(today)
    assert r.due_dates(today).all? { |date| ((date - start).to_i % 14).zero? }
    assert_not_empty r.due_dates(today)
  end

  test "month-end and leap-day anchoring and intervals are unchanged" do
    today = Date.new(2027, 6, 15)
    anchors = [Date.new(2024, 1, 31), Date.new(2024, 2, 29), Date.new(2024, 3, 15), Date.new(2024, 8, 30), Date.new(2023, 12, 31)]
    anchors.each do |start|
      %w[daily weekly monthly yearly].each do |frequency|
        [1, 2, 3].each do |interval|
          # nil, start_on itself, an occurrence date, an off-schedule date, a date after today.
          probe = Finance::Domain.occurrences(start, today, frequency, interval, 10)
          candidates = [nil, start, probe[1], probe[2], probe[2] && probe[2] + 1, start + 45, today + 3].uniq
          candidates.each do |next_on|
            [nil, Date.new(2026, 3, 31)].each do |end_on|
              r = rule(start_on: start, frequency: frequency, interval: interval, next_on: next_on, end_on: end_on)
              r.update_columns(next_on: next_on) # before_save fills a nil next_on with start_on; exercise nil too
              r.reload
              assert_equal reference(r, today), r.due_dates(today),
                "start=#{start} #{frequency}/#{interval} next_on=#{next_on.inspect} end_on=#{end_on.inspect}"
            end
          end
        end
      end
    end
  end

  test "Jan 31 monthly still steps Jan 31, Feb 28, Mar 31 from a late next_on" do
    r = rule(start_on: Date.new(2026, 1, 31), frequency: "monthly", next_on: Date.new(2026, 2, 28))
    assert_equal [Date.new(2026, 2, 28), Date.new(2026, 3, 31), Date.new(2026, 4, 30)], r.due_dates(Date.new(2026, 5, 1))
  end
end
