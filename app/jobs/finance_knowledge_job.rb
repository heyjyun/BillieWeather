class FinanceKnowledgeJob < ApplicationJob
  # Immediately validate this specific explicit human correction. Batch recovery is scheduled separately.
  self.queue_adapter = ActiveJob::QueueAdapters::AsyncAdapter.new(min_threads: 0, max_threads: 1) if !Rails.env.test? && Rails.application.config.active_job.queue_adapter == :inline
  self.enqueue_after_transaction_commit = true

  def perform(user_id, version = nil)
    return unless version
    user = User.find_by(id: user_id)
    user&.with_lock do
      row = Finance::Knowledge.history(user).find_by(version: version, state: "validated")
      Finance::Knowledge.evaluate(user, row) if row
    end
  end
end
