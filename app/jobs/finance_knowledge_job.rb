class FinanceKnowledgeJob < ApplicationJob
  # An optional low-latency wake-up. The scheduled cloud worker recovers the
  # same committed queue row after a restart or a lost Active Job notification.
  self.queue_adapter = ActiveJob::QueueAdapters::AsyncAdapter.new(min_threads: 0, max_threads: 1) if !Rails.env.test? && Rails.application.config.active_job.queue_adapter == :inline
  self.enqueue_after_transaction_commit = true

  def perform(user_id, _version = nil)
    Finance::LearningQueue.run_one(user_id)
  end
end
