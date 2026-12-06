module Finance
  class LearningEvent < ActiveRecord::Base
    KINDS = %w[historical_review reviewed_catalog s0_classified s0_abstained merchant_recognized
      signal_s1 signal_s2 signal_s3 external_classification classification_review decision_feedback
      managed_decision user_review correction evaluation rollback expiry managed_summary managed_reasoning local_review
      extraction_confirmed extraction_corrected].freeze
    validates :kind, inclusion: {in: KINDS}
    self.table_name = "finance_learning_events"
  end
end
