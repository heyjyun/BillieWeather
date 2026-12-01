class AddManagedAiConsentToUsers < ActiveRecord::Migration[8.1]
  def change
    add_column :users, :managed_ai_consented_at, :datetime
  end
end
