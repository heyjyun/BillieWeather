module Finance
  # A card on a credit line: its currency (whose position is the account's currency subledger) and how that currency
  # settles into the line ("partial": the bank converts some charges; "full": all). Never a liability of its own.
  class CreditFacilityInstrument < ActiveRecord::Base
    self.table_name = "finance_credit_facility_instruments"
    MODES = %w[full partial].freeze

    belongs_to :user
    belongs_to :profile, class_name: "Finance::CreditFacilityProfile", foreign_key: :credit_facility_profile_id, inverse_of: :instrument_links
    belongs_to :payment_instrument, class_name: "Finance::PaymentInstrument"

    validates :currency_code, inclusion: {in: Fx::Registry::UNITS.keys}
    validates :settles_into_currency, inclusion: {in: Fx::Registry::UNITS.keys}, allow_nil: true
    validates :settlement_mode, inclusion: {in: MODES}, allow_nil: true
    validate { errors.add(:settlement_mode, :blank) if settles_into_currency.present? != settlement_mode.present? }
    validate { errors.add(:settles_into_currency, :same_currency) if settles_into_currency.present? && settles_into_currency == currency_code }
    validate do
      errors.add(:payment_instrument, :other_account) if payment_instrument && profile && payment_instrument.bank_account_id != profile.bank_account_id
      errors.add(:payment_instrument, :same_owner) if payment_instrument && payment_instrument.user_id != user_id
    end
  end
end
