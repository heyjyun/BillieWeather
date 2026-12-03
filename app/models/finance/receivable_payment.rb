module Finance
  # Money received against an invoice. Several payments make a partial payment history.
  class ReceivablePayment < ActiveRecord::Base
    self.table_name = "finance_receivable_payments"
    include JournalSource

    belongs_to :user
    belongs_to :invoice, class_name: "Finance::ReceivableInvoice", inverse_of: :payments

    belongs_to :ledger_transaction, class_name: "Finance::Transaction", optional: true

    validates :amount, numericality: {greater_than: 0, less_than: 10_000_000_000_000}
    validates :received_on, presence: true
    validates :note, length: {maximum: 200}
    validates :ledger_transaction_id, uniqueness: true, allow_nil: true
    validate :same_owner
    validate :matching_ledger_income

    def self.ledger_income(user)
      Transaction.where(user: user).included.income_kind.where("amount > 0")
    end

    def self.forecast_exclusions(user, as_of:)
      payments = where(user: user, received_on: ..as_of).where.not(ledger_transaction_id: nil).includes(:invoice)
      transactions = ledger_income(user).where(id: payments.select(:ledger_transaction_id), booked_on: ..as_of)
        .includes(:bank_account, :statement).index_by(&:id)
      payments.filter_map do |payment|
        transaction = transactions[payment.ledger_transaction_id]
        transaction.id if payment.matches?(transaction)
      end.sort
    end

    def matches?(transaction)
      transaction && invoice && transaction.user_id == user_id && transaction.amount == amount &&
        transaction.denominated_currency == invoice.currency
    end

    private

    def matching_ledger_income
      return unless ledger_transaction_id
      transaction = self.class.ledger_income(user).find_by(id: ledger_transaction_id)
      errors.add(:ledger_transaction, :invalid) unless matches?(transaction)
    end

    def same_owner
      errors.add(:invoice, :invalid) if invoice && invoice.user_id != user_id
    end
  end
end
