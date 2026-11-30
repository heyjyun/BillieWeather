module Finance
  # The append-only revisions are the learning events. This coalesced queue entry
  # is committed with them. A worker can stop at any point and retry the same book.
  class LearningQueue < ActiveRecord::Base
    self.table_name = "finance_learning_queues"
    belongs_to :user
    BATCH = 32

    def self.wake(user)
      upsert({user_id: user.id, due_at: Time.current}, unique_by: :user_id,
        on_duplicate: Arel.sql("due_at = LEAST(finance_learning_queues.due_at, EXCLUDED.due_at)"))
    end

    # Hourly and explicit recovery callers share the same eligibility gate.
    def self.tick(limit: BATCH) = LearningOrchestrator.tick(limit: limit)
  end
end
