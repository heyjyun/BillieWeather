# Journal consistency (Fable deep architecture, WS02; docs/architecture/journal-consistency.md). Additive only: two
# new tables, nothing existing changes.
#
#   finance_journal_dirty_sources  the outbox. One row says "this source of this Business book changed; its journal
#                                  entry must be compared with it again". Writers only INSERT (same transaction as
#                                  their change), so they never wait for each other or for the poster. No unique
#                                  index on purpose: a marker written while an older one for the same source is
#                                  being processed must survive.
#   finance_journal_states         one row per audited book: when the whole book was last compared with its
#                                  sources, at which revision of the owner's data, and what the comparison found.
#
# Rollback: drop both tables. Markers are a queue of derived work; `rake finance:accounting:reconcile` rebuilds
# everything they stand for from the sources.
class CreateFinanceJournalOutbox < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_journal_dirty_sources do |t|
      t.bigint :book_id, null: false
      t.string :source_type, limit: 60, null: false
      t.bigint :source_id, null: false
      t.integer :attempts, null: false, default: 0
      t.datetime :retry_at
      t.string :last_error, limit: 120
      t.datetime :created_at, null: false, default: -> { "CURRENT_TIMESTAMP" }
      t.index [:book_id, :id], name: "index_finance_journal_dirty_sources_on_book_and_id"
    end
    # The key makes "Delete my financial data" and account deletion remove the markers with the book. A referencing
    # INSERT takes FOR KEY SHARE on the book row; the poster therefore locks the book FOR NO KEY UPDATE (not FOR
    # UPDATE), so a writer never waits for a posting in progress (Finance::Accounting::AutomaticPosting#refresh).
    add_foreign_key :finance_journal_dirty_sources, :finance_books, column: :book_id, on_delete: :cascade

    create_table :finance_journal_states do |t|
      t.bigint :book_id, null: false
      t.datetime :audited_at
      t.string :audited_revision, limit: 80
      t.integer :audits, null: false, default: 0
      t.integer :drift_found, null: false, default: 0
      t.datetime :last_drift_at
      t.jsonb :last_drift
      t.timestamps
      t.index :book_id, unique: true
    end
    add_foreign_key :finance_journal_states, :finance_books, column: :book_id, on_delete: :cascade
  end
end
