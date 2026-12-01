# Ask Billie (global assistant) conversation history: owner-scoped, deletable, and removed by
# Finance::DataDeletion and account deletion. Additive only.
class CreateFinanceAssistantMessages < ActiveRecord::Migration[8.0]
  def change
    create_table :finance_assistant_messages do |t|
      t.references :user, null: false, index: false, foreign_key: {on_delete: :cascade}
      t.string :role, limit: 16, null: false
      t.text :content, null: false
      t.string :page, limit: 40
      t.boolean :financial_context, default: false, null: false
      t.string :provider, limit: 120
      t.datetime :created_at, null: false
      t.index [:user_id, :created_at, :id], name: "index_finance_assistant_messages_on_user_and_time"
      t.check_constraint "role IN ('user', 'assistant')", name: "finance_assistant_message_role"
      t.check_constraint "char_length(content) <= 8000", name: "finance_assistant_message_length"
    end
  end
end
