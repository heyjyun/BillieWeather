module Finance
  # The append-only revisions are the learning events. This coalesced queue entry
  # is committed with them. A worker can stop at any point and retry the same book.
  class LearningQueue < ActiveRecord::Base
    self.table_name = "finance_learning_queues"
    belongs_to :user
    BATCH = 32
    PERIOD = 6.hours

    def self.wake(user)
      upsert({user_id: user.id, due_at: Time.current}, unique_by: :user_id,
        on_duplicate: Arel.sql("due_at = LEAST(finance_learning_queues.due_at, EXCLUDED.due_at)"))
    end

    def self.tick(limit: BATCH, now: Time.current)
      limit = Integer(limit).clamp(1, BATCH)
      # Pick up books written before the durable runner was introduced.
      missing = KnowledgeRevision.where.not(user_id: select(:user_id)).distinct.limit(limit).pluck(:user_id)
      insert_all(missing.map { |id| {user_id: id, due_at: now} }, unique_by: :user_id) unless missing.empty?
      due = where(due_at: ..now).order(:due_at, :user_id).limit(limit).pluck(:user_id)
      due.count { |id| run_one(id, now: now) }
    end

    def self.run_one(user_id, now: Time.current)
      transaction do
        # Ledger and deletion always take the owner row first. Multiple workers
        # skip busy books, and never execute the same evaluation concurrently.
        user = User.lock("FOR UPDATE SKIP LOCKED").find_by(id: user_id)
        next false unless user
        row = lock.where(due_at: ..now).find_by(user_id: user_id)
        next false unless row
        Knowledge.maintain(user, limit: BATCH)
        latest = Knowledge.heads(user)
        if latest.where(category_id: nil, state: %w[shadow active]).exists?
          snapshot = Snapshot.new(user: user, start_date: Date.current.beginning_of_month - 2.months,
            end_date: Date.current.beginning_of_month - 1.day).to_h
          InsightPatterns.observe(user, snapshot, proposal: nil, tier: nil)
        end
        backlog = latest.where("state = 'validated' OR (expires_at <= ? AND state <> 'expired')", now).exists?
        row.update!(checked_at: now, due_at: backlog ? now : now + PERIOD, failures: 0,
          processed_version: user.reload.finance_knowledge_version)
        true
      end
    rescue ActiveRecord::ActiveRecordError, ArgumentError, KeyError => error
      # The work transaction rolled back. Never include payloads or error messages.
      where(user_id: user_id, due_at: ..now).update_all(["failures = LEAST(failures + 1, 20), due_at = ?", now + 5.minutes])
      Rails.logger.warn("BAIE learning worker retry (#{error.class.name})")
      false
    end
  end
end
