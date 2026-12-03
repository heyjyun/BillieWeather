module Finance
  class LearningRun < ActiveRecord::Base
    class Context < ActiveSupport::CurrentAttributes
      attribute :run
    end

    self.table_name = "finance_learning_runs"
    belongs_to :learning_scope, class_name: "Finance::LearningScope"

    # Keep the original failure for audit when an attended run clears the hold.
    scope :held_cloud_failures, -> {
      where(source: "cloud", status: "failed").where("statistics @> ?::jsonb AND NOT jsonb_exists(statistics, 'resolved_by')",
        {retry_state: "awaiting_local_review"}.to_json)
    }
  end
end
