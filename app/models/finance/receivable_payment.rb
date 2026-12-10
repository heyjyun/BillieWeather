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
    validates :client_request_id, format: {with: Finance::ReceivableInvoice::CLIENT_REQUEST_ID}, allow_nil: true
    validate :amount_is_exact, if: -> { new_record? || will_save_change_to_amount? }
    validate :same_owner
    validate :matching_ledger_income

    # True on the object record_payment! returns for a repeated client_request_id: nothing was written this time.
    attr_accessor :replayed
    alias_method :replayed?, :replayed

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

    # amount is numeric(15,2): refused rather than rounded (PWA-161). See Finance::Receivables::ExactAmount.
    def amount_is_exact
      raw = read_attribute_before_type_cast("amount")
      return if raw.nil? || (raw.is_a?(String) && raw.blank?)
      return if Finance::Receivables::ExactAmount.exact?(raw, invoice&.currency)
      errors.add(:amount, :amount_precision, message: I18n.t("billie.receivables.errors.amount_precision"))
    end
  end
end
