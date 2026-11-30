class RecordBaieLayerAccounting < ActiveRecord::Migration[8.0]
  def change
    add_column :ai_usage_events, :intelligence_layer, :string, limit: 2
    add_column :ai_usage_events, :runtime_environment, :string, limit: 16
    add_column :ai_usage_events, :credential_reference, :string, limit: 80
    add_column :ai_usage_events, :requested_model, :string, limit: 120
    add_column :ai_usage_events, :estimated_tokens, :bigint
    add_column :ai_usage_events, :estimated_cost_micros, :bigint
    add_column :ai_usage_events, :actual_cost_micros, :bigint
    add_column :ai_usage_events, :estimated_billing_unit, :string, limit: 16
    add_column :ai_usage_events, :estimated_billing_quantity, :bigint
    add_column :ai_usage_events, :billing_unit, :string, limit: 16
    add_column :ai_usage_events, :billing_quantity, :bigint
    add_column :ai_usage_events, :decision_confidence, :decimal, precision: 7, scale: 6
    add_column :ai_usage_events, :s0_decisions, :integer
    add_column :ai_usage_events, :learned_decisions, :integer
    add_column :ai_model_prices, :billing_unit, :string, limit: 16
    add_column :ai_model_prices, :micros_per_unit, :bigint
    add_column :finance_knowledge_revisions, :origin_usage_event_id, :bigint
    add_index :finance_knowledge_revisions, [:user_id, :created_at], where: "origin_usage_event_id IS NOT NULL", name: "index_knowledge_layer_metrics"
    create_table :finance_classification_outcomes do |t|
      t.references :user, null: false, foreign_key: {on_delete: :cascade}
      t.references :entry, null: false, foreign_key: {to_table: :finance_transactions, on_delete: :cascade}, index: false
      t.references :usage_event, null: false, foreign_key: {to_table: :ai_usage_events, on_delete: :cascade}
      t.bigint :predicted_category_id, null: false
      t.boolean :current_prediction, default: true, null: false
      t.boolean :correct
      t.datetime :reviewed_at
      t.datetime :created_at, null: false
      t.index [:user_id, :entry_id, :usage_event_id], unique: true, name: "index_outcome_entry_event"
      t.index [:user_id, :reviewed_at]
    end
  end
end
