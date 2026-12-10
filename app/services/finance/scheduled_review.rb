module Finance
  # Materialize the last complete local calendar period. The result itself is the durable
  # watermark. Interrupted runs retry the same period and two devices share one result.
  #
  # Every Insights view calls this, so the common case (the stored review already covers the period) reads without
  # locking, and the snapshot is computed outside the lock. The user and preference rows are locked only to write,
  # after re-reading the preference: a concurrent writer of the same period wins, a cadence change recomputes, and a
  # book erase (Finance::DataDeletion clears the cadence under the same user lock) leaves nothing behind.
  class ScheduledReview
    CADENCES = %w[daily weekly monthly].freeze

    def self.refresh(user, now: Time.current)
      preference = Ai::Preference.find_by(user_id: user.id)
      return unless preference&.review_cadence
      period = period_for(preference.review_cadence, user.finance_today(now)) or return
      stored = stored_review(preference, period)
      return stored if stored
      review = build(user, period)
      user.with_lock do
        preference.lock!
        latest = period_for(preference.review_cadence, user.finance_today(now)) or return
        stored = stored_review(preference, latest)
        return stored if stored
        review = build(user, latest) unless latest == period
        preference.update!(last_review: review)
        review
      end
    end

    # {cadence:, first:, last:} of the last complete local period, or nil for an unknown cadence.
    def self.period_for(cadence, today)
      return unless CADENCES.include?(cadence)
      first, after = case cadence
      when "daily" then [today.yesterday, today]
      when "weekly" then [today.beginning_of_week(:monday) - 7, today.beginning_of_week(:monday)]
      when "monthly" then [today.beginning_of_month.prev_month, today.beginning_of_month]
      end
      {cadence: cadence, first: first, last: after.yesterday}
    end

    def self.stored_review(preference, period)
      previous = preference.last_review
      previous if previous && previous["cadence"] == period[:cadence] && previous["to"] == period[:last].iso8601
    end

    def self.build(user, period)
      result = Snapshot.new(user: user, start_date: period[:first], end_date: period[:last]).to_h
      result.slice(:currency, :income, :expenses, :net, :transaction_count, :uncategorized_count)
        .merge(from: period[:first], to: period[:last], cadence: period[:cadence]).as_json
    end
    private_class_method :period_for, :stored_review, :build
  end
end
