module Finance
  # One cryptocurrency position inside a crypto account (spec §13: "multiple holdings within the same
  # account"). Quantity is a decimal, never a float — fractional holdings (0.00000001 BTC) must stay exact.
  class CryptoHolding < ActiveRecord::Base
    self.table_name = "finance_crypto_holdings"

    belongs_to :bank_account, class_name: "Finance::BankAccount", inverse_of: :crypto_holdings
    belongs_to :user

    validates :crypto_asset_id, presence: true
    validate { errors.add(:crypto_asset_id, :invalid) unless CryptoAsset.exists?(crypto_asset_id) }
    validates :crypto_asset_id, uniqueness: {scope: :bank_account_id}
    validates :quantity, numericality: {greater_than_or_equal_to: 0}
    validates :cost_basis, numericality: {greater_than_or_equal_to: 0}, allow_nil: true

    before_validation { self.user_id ||= bank_account&.user_id }

    def asset
      CryptoAsset.find(crypto_asset_id)
    end

    def symbol
      asset&.fetch("symbol", nil)
    end
  end
end
