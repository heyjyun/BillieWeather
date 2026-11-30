class AddBaieRoutingMetadata < ActiveRecord::Migration[8.0]
  def change
    add_column :ai_preferences, :baie_layers, :jsonb, default: {}, null: false
    add_column :ai_usage_events, :simulated, :boolean, default: false, null: false
  end
end
