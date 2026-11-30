module Finance
  # One applied prediction per ledger entry and request. Only an explicit user
  # review of the currently applied prediction supplies a label.
  class ClassificationOutcome < ActiveRecord::Base
    self.table_name = "finance_classification_outcomes"

    def self.review(user, entry, category_id)
      return unless category_id
      outcome = where(user_id: user.id, entry_id: entry.id, current_prediction: true).order(id: :desc).first
      return unless outcome && outcome.reviewed_at.nil?
      LearningScope.for_user(user).record!("classification_review")
      outcome.update!(correct: outcome.predicted_category_id == category_id, reviewed_at: Time.current)
    end
  end
end
