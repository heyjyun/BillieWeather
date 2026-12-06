module Finance
  # What a financial institution actually posted (multi-currency-ledger.md §5). Written only by
  # Finance::Settlements::Recorder. Confirmed settlements are corrected by reversal, never edited.
  class Settlement < ActiveRecord::Base
    self.table_name = "finance_settlements"
    include JournalSource

    RATE_SOURCES = %w[disclosed derived none].freeze

    belongs_to :user
    belongs_to :bank_account, class_name: "Finance::BankAccount"
    belongs_to :account_currency_ledger, class_name: "Finance::AccountCurrencyLedger"
    belongs_to :source_transaction, class_name: "Finance::Transaction", optional: true
    belongs_to :source_statement, class_name: "Finance::Statement", optional: true
    belongs_to :reverses_settlement, class_name: "Finance::Settlement", optional: true
    has_many :allocations, class_name: "Finance::SettlementAllocation", inverse_of: :settlement, dependent: :destroy

    scope :confirmed, -> { where(status: "confirmed") }

    validates :settled_currency, inclusion: {in: Fx::Registry::UNITS.keys}
    validates :status, inclusion: {in: %w[confirmed reversed]}
    validates :rate_source, inclusion: {in: RATE_SOURCES}
    validates :settlement_date, :fingerprint, presence: true
    validate :native_precision
    validate { errors.add(:account_currency_ledger, :invalid) if account_currency_ledger && (account_currency_ledger.bank_account_id != bank_account_id || account_currency_ledger.currency_code != settled_currency) }
    validate { errors.add(:bank_account, :same_owner) if bank_account && bank_account.user_id != user_id }
    # Confirmed facts are immutable; only the status may move to reversed.
    validate(on: :update) { errors.add(:base, :immutable) if (changed - %w[status updated_at]).any? || (status_changed? && status_was != "confirmed") }

    private

    def native_precision
      places = Fx::Registry::UNITS[settled_currency] or return
      [settled_amount, fee_amount].compact.each do |value|
        errors.add(:settled_amount, :invalid) if value.to_d != value.to_d.round([places, 4].min)
      end
    end
  end
end
