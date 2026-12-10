module Finance
  # Which occurrences of a recurring rule the cash-flow forecast still expects (PWA-046).
  #
  # Identity of an occurrence: (rule, date). It is HANDLED, and never projected again, when any stored
  # finance_transactions row carries (recurring_rule_id, recurring_on) for it: a posted entry, a real
  # transaction linked by Finance::RecurringMatcher#link! (the link is those two columns on the primary
  # transaction; RecurringMatchMember rows only list its companions), live or in the trash. The unique
  # index index_finance_transactions_recurring_once covers trashed rows too, so an occurrence a person
  # posted and then trashed is neither posted nor forecast a second time. A skipped occurrence is behind
  # next_on and is never enumerated.
  #
  # Future occurrences (after today, inside the window) that are not handled are always expected.
  #
  # An occurrence due today or earlier that is not handled is expected only while its money can still be
  # outside the current balance. That depends on what the rule does with a due date:
  #
  #   auto_record                every due date (RecurringPoster posts each one; next_on bounds the list).
  #   smart_match                a due date with no real candidate transaction (RecurringPoster will post it).
  #                              With a candidate the payment is already in the ledger and in the balance;
  #                              it only waits for the link or the person's review.
  #   confirm_before_recording   only the latest due date, and only without a real candidate transaction:
  #                              one obligation waiting for the person, counted once. Older unconfirmed
  #                              dates have expired for the forecast: next_on never advances for these
  #                              rules, so counting each of them subtracted one payment per elapsed period.
  #   forecast_only              only an occurrence due today without a real candidate. Past ones have
  #                              expired: the schedule is informational and nothing is ever posted for it
  #                              (every loan repayment rule is forecast_only).
  #
  # "Real candidate" is RecurringMatcher#evaluate's own test (same account and kind, amount within the
  # rule's tolerance, within MATCH_WINDOW_DAYS of the date, not rejected by the person for this rule).
  # Read-only: nothing is linked, posted or repaired here.
  class RecurringForecastOccurrences
    # Due dates of a smart_match rule older than this many occurrences are not evaluated (each evaluation
    # is a few queries) and not expected: an occurrence left unresolved that long is not a forecastable payment.
    EVALUATED_DUE_DATES = 12
    PERIOD_DAYS = {"daily" => 1, "weekly" => 7, "monthly" => 31}.freeze

    def initialize(user, today: user.finance_today, matcher: nil)
      @user = user
      @today = today
      @matcher = matcher
    end

    # Dates to project for `rule`, oldest first: expected due dates (today or earlier) and unhandled future
    # dates up to `through` (inclusive). The caller applies a due date on today's bucket.
    def dates(rule, through:)
      (due(rule) + upcoming(rule, through: through)).uniq
    end

    def due(rule)
      return [] if rule.paused
      candidates = case rule.recording_method
      when "auto_record" then rule.due_dates(@today)
      when "smart_match" then rule.due_dates(@today).last(EVALUATED_DUE_DATES)
      when "confirm_before_recording" then [latest_due(rule)].compact
      else [latest_due(rule)].compact.select { |date| date == @today }
      end
      candidates = candidates.reject { |date| handled?(rule, date) }
      return candidates if rule.recording_method == "auto_record"
      candidates.reject { |date| paid_unlinked?(rule, date) }
    end

    def upcoming(rule, through:)
      return [] if rule.paused || through <= @today
      rule.upcoming((through - @today).to_i + 2, from: @today + 1, through: through).reject { |date| handled?(rule, date) }
    end

    def handled?(rule, date) = handled.include?([rule.id, date])

    # The latest scheduled date on or before today (never before next_on, never after end_on), or nil.
    # Not RecurringRule#due_dates.last: that list starts at next_on and stops after 120 dates, and next_on
    # never advances for a rule that is never posted.
    def latest_due(rule)
      last = [@today, rule.end_on].compact.min
      first = [rule.next_on || rule.start_on, rule.start_on].max
      return nil if last < first
      span = PERIOD_DAYS.fetch(rule.frequency.to_s, 366) * [rule.interval.to_i, 1].max
      current = on_or_after(rule, [last - span, first].max)
      latest = nil
      while current <= last
        latest = current
        current = Domain.next_occurrence(rule.start_on, current, rule.frequency, rule.interval)
      end
      latest
    end

    private

    # Every (rule, date) a stored transaction carries, live or trashed, in one query.
    def handled
      @handled ||= Transaction.where(user_id: @user.id).where.not(recurring_rule_id: nil).where.not(recurring_on: nil)
        .distinct.pluck(:recurring_rule_id, :recurring_on).to_set
    end

    def paid_unlinked?(rule, date)
      @matcher ||= RecurringMatcher.new(@user)
      @matcher.evaluate(rule, date).outcome != :none
    end

    def on_or_after(rule, date)
      (date <= rule.start_on) ? rule.start_on : Domain.next_occurrence(rule.start_on, date - 1, rule.frequency, rule.interval)
    end
  end
end
