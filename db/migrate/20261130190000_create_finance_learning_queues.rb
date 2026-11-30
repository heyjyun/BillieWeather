class CreateFinanceLearningQueues < ActiveRecord::Migration[8.0]
  def change
    create_table :finance_learning_queues do |t|
      t.references :user, null: false, index: {unique: true}, foreign_key: {on_delete: :cascade}
      t.datetime :due_at, null: false
      t.datetime :checked_at
      t.bigint :processed_version, default: 0, null: false
      t.integer :failures, default: 0, null: false
      t.index [:due_at, :user_id]
    end
  end
end
