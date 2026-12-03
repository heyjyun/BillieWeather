class CreatePendingAccountingPosts < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_pending_accounting_posts do |t|
      t.references :book, null: false, foreign_key: {to_table: :finance_books, on_delete: :cascade}, index: false
      t.string :source_type, null: false
      t.bigint :source_id, null: false
      t.date :rate_on, null: false
      t.index [:book_id, :source_type, :source_id], unique: true
      t.index :rate_on
    end
  end
end
