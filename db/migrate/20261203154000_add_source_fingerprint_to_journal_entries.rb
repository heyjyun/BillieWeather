class AddSourceFingerprintToJournalEntries < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_journal_entries, :source_fingerprint, :string, limit: 64
  end
end
