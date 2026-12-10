# Removes per-request AI metadata after 90 days, and sign-in records (login history, its IP addresses and the
# account's current/previous sign-in IP) after the five-year period in LoginEvents::Retention. A user's
# transaction records, learned rules, learning-run costs and sign-in timestamps remain available.
# Scheduled daily in Production as the `billie-prod-privacy-retention` Cloud Run job (docs/operations/SCHEDULED_JOBS.md).
# Sign-in retention runs first and on its own, so a problem in the AI step can never hold back the five-year rule.
#
# One person's failure never holds back the others: their cleanup rolls back on its own, it is logged (internal id
# only), the run continues, and a PartialFailure is raised at the end (with the counts) so the scheduled job fails and
# is retried.
class PrivacyRetention
  class PartialFailure < StandardError
    attr_reader :result, :failures

    def initialize(result, failures)
      @result, @failures = result, failures
      super("AI usage retention failed for #{failures} account(s)")
    end
  end

  # Named in config/data_lifecycle.yml (retention policy `ai_usage_90d`).
  AI_USAGE_RETENTION = 90.days

  def self.call(now: Time.current, env: ENV)
    login = LoginEvents::Retention.call(now: now, env: env)
    usage_cutoff = now - AI_USAGE_RETENTION
    deleted = 0
    failures = 0

    # AI request and learning writers use the account lock. Recheck the age under the
    # same lock so overlapping cleanup runs also leave references and counts consistent.
    expired_events = Ai::UsageEvent.where(created_at: ...usage_cutoff)
    User.where(id: expired_events.select(:user_id)).select(:id).find_each do |candidate|
      removed = User.transaction(requires_new: true) do
        next 0 unless User.where(id: candidate.id).lock.pick(:id)
        expired = expired_events.where(user_id: candidate.id)
        ids = expired.select(:id)
        Finance::KnowledgeRevision.where(origin_usage_event_id: ids).update_all(origin_usage_event_id: nil)
        Finance::LearningRun.where(usage_event_id: ids).update_all(usage_event_id: nil)
        # Classification outcome metadata has a cascading FK. Its underlying ledger entries remain.
        expired.delete_all
      end
      deleted += removed.to_i
    rescue ActiveRecord::ActiveRecordError => error
      failures += 1
      Rails.logger.warn("[privacy_retention] user #{candidate.id} failed: #{error.class}")
    end

    result = {ai_usage_events_removed: deleted}.merge(login)
    raise PartialFailure.new(result, failures) if failures.positive?
    result
  end
end
