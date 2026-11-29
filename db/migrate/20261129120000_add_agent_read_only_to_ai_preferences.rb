class AddAgentReadOnlyToAiPreferences < ActiveRecord::Migration[8.1]
  def change
    add_column :ai_preferences, :agent_read_only, :boolean, default: false, null: false
  end
end
