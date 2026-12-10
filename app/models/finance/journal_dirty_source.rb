module Finance
  # The journal outbox (docs/architecture/journal-consistency.md §3). Written by Accounting::Outbox only.
  class JournalDirtySource < ActiveRecord::Base
    self.table_name = "finance_journal_dirty_sources"

    scope :due, ->(now = Time.current) { where(retry_at: nil).or(where(retry_at: ..now)) }
  end
end
