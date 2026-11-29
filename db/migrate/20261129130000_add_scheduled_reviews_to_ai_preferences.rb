class AddScheduledReviewsToAiPreferences < ActiveRecord::Migration[8.1]
  def change
    add_column :ai_preferences, :review_cadence, :string
    add_column :ai_preferences, :last_review, :jsonb
  end
end
