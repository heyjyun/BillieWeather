module Finance
  # A saved Financing Engine simulation ("what if"). It is never a real record: it never changes a loan account,
  # a balance, a payment or a transaction, and it is not counted anywhere. Inputs are the tool's own parameters.
  class FinancingScenario < ActiveRecord::Base
    self.table_name = "finance_financing_scenarios"
    TOOLS = %w[calculator amortization early_payoff installments refinance comparison affordability].freeze
    MAX_INPUT_BYTES = 8_000

    belongs_to :user

    validates :name, presence: true, length: {maximum: 100}, format: {with: /\A[^\p{Cc}]*\z/}
    validates :tool, inclusion: {in: TOOLS}
    validate { errors.add(:inputs, :invalid) unless inputs.is_a?(Hash) && inputs.to_json.bytesize <= MAX_INPUT_BYTES }
    validate do
      errors.add(:fixed_asset_id, :invalid) if fixed_asset_id && !FixedAsset.exists?(id: fixed_asset_id, user_id: user_id)
      errors.add(:bank_account_id, :invalid) if bank_account_id && !BankAccount.exists?(id: bank_account_id, user_id: user_id)
    end

    before_validation { self.name = name.to_s.squish }
  end
end
