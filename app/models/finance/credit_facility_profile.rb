module Finance
  # What is known about a credit line beyond its account row (credit limit, currency, unknown-or-known balance live on
  # finance_bank_accounts): whether several cards share it, the last observed available credit and its date, whether
  # the amount owed is known, and whether instalment plans exist. Unknown values stay nil/"unknown", never 0.
  # Utilized credit is derived (limit − available) and is never the amount owed.
  class CreditFacilityProfile < ActiveRecord::Base
    self.table_name = "finance_credit_facility_profiles"
    OUTSTANDING = %w[unknown known].freeze
    INSTALLMENTS = %w[unknown present none].freeze
    SOURCES = %w[text screenshot ai manual statement].freeze

    belongs_to :user
    belongs_to :bank_account, class_name: "Finance::BankAccount"
    has_many :instrument_links, class_name: "Finance::CreditFacilityInstrument", inverse_of: :profile, dependent: :delete_all

    validates :outstanding_status, inclusion: {in: OUTSTANDING}
    validates :installment_status, inclusion: {in: INSTALLMENTS}
    validates :source, inclusion: {in: SOURCES}
    validates :available_credit, numericality: {greater_than_or_equal_to: 0}, allow_nil: true
    validate { errors.add(:bank_account, :same_owner) if bank_account && bank_account.user_id != user_id }
    validate { errors.add(:bank_account, :not_a_liability) if bank_account && !Domain.liability?(BankAccount::SUBTYPES[bank_account.account_type] || bank_account.account_type) }
    validate { errors.add(:available_credit, :exceeds_limit) if available_credit && bank_account&.credit_limit && available_credit > bank_account.credit_limit }
    validate { errors.add(:available_credit_on, :blank) if available_credit && available_credit_on.nil? }

    # Limit − available, when both are known and consistent; nil otherwise (never a guess).
    def utilized_credit
      limit = bank_account&.credit_limit
      return nil unless limit && available_credit && available_credit <= limit
      limit - available_credit
    end

    def outstanding_known? = outstanding_status == "known"

    # Plain, structured summary for read handlers and APIs.
    def summary
      {shared: shared, credit_limit: money(bank_account&.credit_limit), available_credit: money(available_credit),
       available_credit_on: available_credit_on&.iso8601, utilized_credit: money(utilized_credit), outstanding_known: outstanding_known?,
       installments: installment_status,
       cards: instrument_links.includes(:payment_instrument).order(:id).map do |link|
         {label: link.payment_instrument.label, last4: link.payment_instrument.last4, currency: link.currency_code,
          settles_into: link.settles_into_currency, settlement_mode: link.settlement_mode}.compact
       end}
    end

    private

    # Decimal-safe "1234.50" (never through Float).
    def money(value)
      return nil if value.nil?
      whole, fraction = value.round(2).to_s("F").split(".")
      "#{whole}.#{(fraction.to_s + "00")[0, 2]}"
    end
  end
end
