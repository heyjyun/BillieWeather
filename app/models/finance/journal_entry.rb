module Finance
  # A balanced, immutable accounting entry in the book's functional currency. Corrections are reversals.
  class JournalEntry < ActiveRecord::Base
    self.table_name = "finance_journal_entries"
    TYPES = %w[transaction settlement repayment transfer accrual receipt revaluation adjustment reversal opening].freeze

    belongs_to :user
    belongs_to :book, class_name: "Finance::Book"
    belongs_to :reverses_entry, class_name: "Finance::JournalEntry", optional: true
    has_many :lines, class_name: "Finance::JournalLine", inverse_of: :journal_entry, dependent: :destroy

    validates :entry_type, inclusion: {in: TYPES}
    validates :status, inclusion: {in: %w[posted reversed]}
    validates :functional_currency, inclusion: {in: Fx::Registry::UNITS.keys}
    validates :source_key, presence: true, uniqueness: {scope: :book_id}
    validate :balanced, on: :create
    validate { errors.add(:book, :same_owner) if book && book.user_id != user_id }
    validate(on: :update) { errors.add(:base, :immutable) if (changed - %w[status]).any? || (status_changed? && status_was != "posted") }

    scope :posted, -> { where(status: "posted") }

    def balanced?
      lines.sum { |l| l.functional_amount.to_d }.zero?
    end

    private

    def balanced
      errors.add(:lines, :blank) if lines.size < 2
      errors.add(:lines, :unbalanced) unless balanced?
      errors.add(:lines, :currency) if lines.any? { |l| l.native_currency == functional_currency && l.native_amount.to_d != l.functional_amount.to_d }
    end
  end
end
