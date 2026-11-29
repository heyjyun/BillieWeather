module Finance
  # Materialize the last complete local calendar period. The result itself is the durable
  # watermark. Interrupted runs retry the same period and two devices share one result.
  class ScheduledReview
    CADENCES = %w[daily weekly monthly].freeze

    def self.refresh(user, now: Time.current)
      preference = Ai::Preference.find_by(user_id: user.id)
      return unless preference&.review_cadence
      user.with_lock do
        preference.lock!
        cadence = preference.review_cadence
        return unless CADENCES.include?(cadence)
        today = now.in_time_zone(user.time_zone.presence || "America/Chicago").to_date
        first, after = case cadence
        when "daily" then [today.yesterday, today]
        when "weekly" then [today.beginning_of_week(:monday) - 7, today.beginning_of_week(:monday)]
        when "monthly" then [today.beginning_of_month.prev_month, today.beginning_of_month]
        end
        last = after.yesterday
        previous = preference.last_review
        return previous if previous && previous["cadence"] == cadence && previous["to"] == last.iso8601
        result = Snapshot.new(user: user, start_date: first, end_date: last).to_h
        review = result.slice(:currency, :income, :expenses, :net, :transaction_count, :uncategorized_count)
          .merge(from: first, to: last, cadence: cadence).as_json
        preference.update!(last_review: review)
        review
      end
    end
  end
end
