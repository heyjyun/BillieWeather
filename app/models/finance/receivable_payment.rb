module Finance
  # Money received against an invoice. Several payments make a partial payment history.
  class ReceivablePayment < ActiveRecord::Base
    self.table_name = "finance_receivable_payments"

    belongs_to :user
    belongs_to :invoice, class_name: "Finance::ReceivableInvoice", inverse_of: :payments

    validates :amount, numericality: {greater_than: 0, less_than: 10_000_000_000_000}
    validates :received_on, presence: true
    validates :note, length: {maximum: 200}
    validate :same_owner

    private

    def same_owner
      errors.add(:invoice, :invalid) if invoice && invoice.user_id != user_id
    end
  end
end
