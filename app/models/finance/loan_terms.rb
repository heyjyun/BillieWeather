module Finance
  # The contractual terms of one loan account (Financing Engine, docs/architecture/fixed-assets.md). The loan
  # itself stays a liability account (finance_bank_accounts) whose ledger balance is the outstanding principal;
  # this optional row adds what a balance cannot say. Every field may be unknown: nothing is assumed or filled
  # in. `contractual_rate` (the note rate) and `apr` (cost of credit including fees) are kept apart.
  class LoanTerms < ActiveRecord::Base
    self.table_name = "finance_loan_terms"

    LOAN_TYPES = %w[mortgage vehicle personal student business equipment installment credit_line other].freeze
    RATE_TYPES = %w[fixed variable].freeze
    FREQUENCIES = %w[weekly biweekly semimonthly monthly quarterly annually].freeze
    STATUSES = %w[active paid_off refinanced closed].freeze
    MONEY = {greater_than_or_equal_to: 0, less_than: 10**13}.freeze
    RATE = {greater_than_or_equal_to: 0, less_than: 100}.freeze

    belongs_to :user
    belongs_to :bank_account, class_name: "Finance::BankAccount"

    validates :bank_account_id, uniqueness: {scope: :user_id}
    validates :lender, length: {maximum: 100}
    validates :loan_type, inclusion: {in: LOAN_TYPES}, allow_nil: true
    validates :rate_type, inclusion: {in: RATE_TYPES}, allow_nil: true
    validates :payment_frequency, inclusion: {in: FREQUENCIES}, allow_nil: true
    validates :status, inclusion: {in: STATUSES}
    validates :original_principal, :scheduled_payment, :fees, :balloon_amount, numericality: MONEY, allow_nil: true
    validates :contractual_rate, :apr, numericality: RATE, allow_nil: true
    validates :term_months, numericality: {only_integer: true, in: 1..1200}, allow_nil: true
    validates :interest_only_months, numericality: {only_integer: true, in: 0..1200}, allow_nil: true
    validates :prepayment_terms, :collateral, length: {maximum: 200}
    validates :note, length: {maximum: 2000}
    validate do
      errors.add(:bank_account, :invalid) if bank_account && (bank_account.user_id != user_id || !bank_account.liability?)
      errors.add(:maturity_on, :invalid) if origination_on && maturity_on && maturity_on < origination_on
    end

    before_validation do
      self.lender = lender.to_s.squish.presence
      %i[loan_type rate_type payment_frequency prepayment_terms collateral].each { |field| self[field] = self[field].presence }
    end

    # Outstanding principal = what the loan account says is owed (positive), or nil when unknown.
    def outstanding(balances) = (balance = balances[bank_account_id]) && -balance.to_d
  end
end
