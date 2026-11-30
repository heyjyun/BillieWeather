class AddLearningAuthorizations < ActiveRecord::Migration[8.0]
  def change
    add_column :finance_learning_queues, :authorization, :string, limit: 64
    add_column :finance_learning_queues, :authorization_expires_at, :datetime
    add_column :finance_learning_queues, :next_nomination_at, :datetime
    add_index :finance_learning_queues, :next_nomination_at, where: '"authorization" IS NOT NULL'
  end
end
