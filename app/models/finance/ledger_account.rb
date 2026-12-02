module Finance
  # Chart-of-accounts entry of a book (double-entry foundation, multi-currency-ledger.md §6).
  class LedgerAccount < ActiveRecord::Base
    self.table_name = "finance_ledger_accounts"
    CLASSES = %w[asset liability equity income expense].freeze

    belongs_to :user
    belongs_to :book, class_name: "Finance::Book"
    belongs_to :bank_account, class_name: "Finance::BankAccount", optional: true
    belongs_to :parent, class_name: "Finance::LedgerAccount", optional: true
    has_many :journal_lines, class_name: "Finance::JournalLine", dependent: :restrict_with_error

    validates :code, presence: true, length: {maximum: 20}, uniqueness: {scope: :book_id}
    validates :name, presence: true, length: {maximum: 120}
    validates :account_class, inclusion: {in: CLASSES}
    validates :currency, inclusion: {in: Fx::Registry::UNITS.keys}, allow_nil: true
    validate { errors.add(:book, :same_owner) if book && book.user_id != user_id }
  end
end
