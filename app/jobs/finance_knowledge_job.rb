class FinanceKnowledgeJob < ApplicationJob
  # Dedicated short, DB-only task. Deployments with an external queue use it. The
  # inline deployment uses a single worker; a validated revision is its durable checkpoint.
  self.queue_adapter = ActiveJob::QueueAdapters::AsyncAdapter.new(min_threads: 0, max_threads: 1) if !Rails.env.test? && Rails.application.config.active_job.queue_adapter == :inline
  self.enqueue_after_transaction_commit = true
  retry_on ActiveRecord::Deadlocked, wait: 2.seconds, attempts: 3

  def perform(user_id, version = nil)
    user = User.find_by(id: user_id)
    return unless user
    user.with_lock do
      if version
        row = Finance::Knowledge.history(user).find_by(version: version, state: "validated")
        Finance::Knowledge.evaluate(user, row) if row
      else
        Finance::Knowledge.maintain(user, limit: 8)
      end
    end
  end
end
