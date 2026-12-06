# Ask Billie conversation history across devices (D06, docs/architecture/conversation-history.md): every turn
# belongs to one book. NULL is the website ledger's conversation (all rows before this migration); an app's local
# book is "book:<book_uuid>". Additive only.
class AddBookKeyToFinanceAssistantMessages < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_assistant_messages, :book_key, :string, limit: 80
    add_index :finance_assistant_messages, [:user_id, :book_key, :created_at, :id], name: "index_finance_assistant_messages_on_user_book_time"
  end
end
