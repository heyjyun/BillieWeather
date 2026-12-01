# Removes per-request AI metadata after 90 days, and sign-in records (login history, its IP addresses and the
# account's current/previous sign-in IP) after the five-year period in LoginEvents::Retention. A user's
# transaction records, learned rules, learning-run costs and sign-in timestamps remain available.
# Scheduled daily in Production as the `billie-prod-privacy-retention` Cloud Run job (docs/operations/SCHEDULED_JOBS.md).
# Sign-in retention runs first and on its own, so a problem in the AI step can never hold back the five-year rule.
class PrivacyRetention
  def self.call(now: Time.current, env: ENV)
    login = LoginEvents::Retention.call(now: now, env: env)
    usage_cutoff = now - 90.days
    deleted = 0

    # AI request and learning writers use the account lock. Recheck the age under the
    # same lock so overlapping cleanup runs also leave references and counts consistent.
    expired_events = Ai::UsageEvent.where(created_at: ...usage_cutoff)
    User.where(id: expired_events.select(:user_id)).select(:id).find_each do |candidate|
      User.transaction do
        next unless User.where(id: candidate.id).lock.pick(:id)
        expired = expired_events.where(user_id: candidate.id)
        ids = expired.select(:id)
        Finance::KnowledgeRevision.where(origin_usage_event_id: ids).update_all(origin_usage_event_id: nil)
        Finance::LearningRun.where(usage_event_id: ids).update_all(usage_event_id: nil)
        # Classification outcome metadata has a cascading FK. Its underlying ledger entries remain.
        deleted += expired.delete_all
      end
    end

    {ai_usage_events_removed: deleted}.merge(login)
  end
end
