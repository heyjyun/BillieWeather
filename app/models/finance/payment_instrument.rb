module Finance
  # A card or wallet that draws on one financial account. Several instruments may share one account, its
  # currency subledgers and its credit limit; liabilities are only ever computed on the account.
  class PaymentInstrument < ActiveRecord::Base
    self.table_name = "finance_payment_instruments"
    TYPES = %w[physical_card virtual_card digital_wallet other].freeze

    belongs_to :user
    belongs_to :bank_account, class_name: "Finance::BankAccount", inverse_of: :payment_instruments
    has_many :transactions, class_name: "Finance::Transaction", dependent: :restrict_with_error

    validates :instrument_type, inclusion: {in: TYPES}
    validates :last4, format: {with: /\A\d{4}\z/}, allow_nil: true
    validates :label, length: {maximum: 60}
    validates :identity_key, format: {with: /\A[0-9a-f]{64}\z/}, uniqueness: {scope: :user_id}, allow_nil: true
    validate { errors.add(:bank_account, :same_owner) if bank_account && bank_account.user_id != user_id }
  end
end
