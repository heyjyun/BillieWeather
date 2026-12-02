module Finance
  # Debit (positive) or credit (negative) of one ledger account, with its native amount and the rate used.
  class JournalLine < ActiveRecord::Base
    self.table_name = "finance_journal_lines"

    belongs_to :user
    belongs_to :journal_entry, class_name: "Finance::JournalEntry", inverse_of: :lines
    belongs_to :ledger_account, class_name: "Finance::LedgerAccount"
    belongs_to :account_currency_ledger, class_name: "Finance::AccountCurrencyLedger", optional: true

    validates :native_currency, inclusion: {in: Fx::Registry::UNITS.keys}
    validates :functional_amount, :native_amount, presence: true
    validate { errors.add(:base, :immutable) if persisted? && changed? }
    validate { errors.add(:ledger_account, :same_owner) if ledger_account && ledger_account.user_id != user_id }
  end
end
