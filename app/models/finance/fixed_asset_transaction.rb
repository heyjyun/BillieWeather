module Finance
  # Says that a real transaction (rent received, a repair, a loan payment, the purchase or the sale) belongs
  # to an asset. The transaction itself is unchanged and still counts once in Transactions, Reports and the
  # forecast; each transaction can belong to at most one asset.
  class FixedAssetTransaction < ActiveRecord::Base
    self.table_name = "finance_fixed_asset_transactions"

    ROLES = %w[income operating_expense debt_service capital_improvement acquisition disposal].freeze

    belongs_to :user
    belongs_to :fixed_asset, class_name: "Finance::FixedAsset", inverse_of: :transaction_links
    belongs_to :entry, class_name: "Finance::Transaction", foreign_key: :transaction_id

    validates :role, inclusion: {in: ROLES}
    validates :transaction_id, uniqueness: {scope: :user_id}
    validate do
      errors.add(:fixed_asset, :invalid) if fixed_asset && fixed_asset.user_id != user_id
      errors.add(:entry, :invalid) if entry && entry.user_id != user_id
    end

    # The suggested role from the transaction's sign: money in is income, money out an operating cost.
    def self.suggested_role(transaction) = transaction.amount.to_d.positive? ? "income" : "operating_expense"
  end
end
