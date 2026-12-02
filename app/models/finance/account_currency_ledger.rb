module Finance
  # One native-currency position of a financial account. Created only from evidence (multi-currency-ledger.md §1):
  # the primary currency, a confirmed posting, a dated balance observation, or an explicit user statement.
  class AccountCurrencyLedger < ActiveRecord::Base
    self.table_name = "finance_account_currency_ledgers"
    ORIGINS = %w[primary posting observation user].freeze

    belongs_to :user
    belongs_to :bank_account, class_name: "Finance::BankAccount", inverse_of: :currency_ledgers
    belongs_to :ledger_account, class_name: "Finance::LedgerAccount", optional: true

    validates :currency_code, inclusion: {in: Fx::Registry::UNITS.keys}, uniqueness: {scope: :bank_account_id}
    validates :origin, inclusion: {in: ORIGINS}
    validates :status, inclusion: {in: %w[active closed]}
    validate { errors.add(:bank_account, :same_owner) if bank_account && bank_account.user_id != user_id }

    scope :active, -> { where(status: "active") }

    # Idempotent. Concurrent callers converge on the one row thanks to the unique index.
    def self.ensure!(account, currency, origin:)
      find_by(bank_account_id: account.id, currency_code: currency) || begin
        # A savepoint: a concurrent creator's unique violation must not abort the caller's transaction.
        transaction(requires_new: true) { create!(user_id: account.user_id, bank_account: account, currency_code: currency, origin: origin) }
      rescue ActiveRecord::RecordNotUnique
        find_by!(bank_account_id: account.id, currency_code: currency)
      end
    end
  end
end
