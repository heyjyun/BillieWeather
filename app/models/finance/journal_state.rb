module Finance
  # When a Business book's journal was last compared with all of its sources (Accounting::Consistency.audit).
  class JournalState < ActiveRecord::Base
    self.table_name = "finance_journal_states"

    belongs_to :book
  end
end
