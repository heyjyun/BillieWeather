# Removes aged sign-in addresses and per-request AI metadata. A user's transaction records,
# learned rules, learning-run costs and sign-in timestamps remain available.
class PrivacyRetention
  def self.call(now: Time.current)
    ip_cutoff = now - 30.days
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

    current = User.where.not(current_sign_in_ip: nil)
      .where("current_sign_in_at < ? OR current_sign_in_at IS NULL", ip_cutoff)
      .update_all(current_sign_in_ip: nil)
    previous = User.where.not(last_sign_in_ip: nil)
      .where("last_sign_in_at < ? OR last_sign_in_at IS NULL", ip_cutoff)
      .update_all(last_sign_in_ip: nil)

    {ai_usage_events_removed: deleted, current_sign_in_ips_cleared: current, last_sign_in_ips_cleared: previous}
  end
end
