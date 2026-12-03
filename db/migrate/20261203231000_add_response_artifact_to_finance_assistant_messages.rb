class AddResponseArtifactToFinanceAssistantMessages < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_assistant_messages, :response_artifact, :jsonb
  end
end
