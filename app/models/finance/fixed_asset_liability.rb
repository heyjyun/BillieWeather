module Finance
  # A loan account (mortgage, vehicle loan, other loan) that finances an asset. The balance owed is the
  # account's own ledger balance, read live; this row only records which asset it belongs to and, when the
  # person knows it, the original principal (for repayment progress). One account, one asset.
  class FixedAssetLiability < ActiveRecord::Base
    self.table_name = "finance_fixed_asset_liabilities"

    belongs_to :user
    belongs_to :fixed_asset, class_name: "Finance::FixedAsset", inverse_of: :liability_links
    belongs_to :bank_account, class_name: "Finance::BankAccount"

    validates :bank_account_id, uniqueness: {scope: :user_id}
    validates :original_principal, numericality: {greater_than: 0, less_than: 10**13}, allow_nil: true
    validate do
      errors.add(:fixed_asset, :invalid) if fixed_asset && fixed_asset.user_id != user_id
      errors.add(:bank_account, :invalid) if bank_account && (bank_account.user_id != user_id || !bank_account.liability?)
    end
  end
end
