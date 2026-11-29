class AddAiRoutingAndUsageAdmission < ActiveRecord::Migration[8.1]
  def change
    add_column :ai_usage_events, :reserved_until, :datetime
    add_column :ai_usage_events, :accounted_tokens, :bigint
    add_column :ai_usage_events, :accounted_cost_micros, :bigint
    add_column :ai_usage_events, :usage_reported, :boolean
    add_column :ai_usage_events, :provider_attempts, :integer
    add_column :ai_subscriptions, :billing_event_sequence, :bigint
  end
end
