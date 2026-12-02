module Finance
  # A loan account (mortgage, vehicle loan, other loan) that finances an asset. The balance owed is the
  # account's own ledger balance, read live; this row only records which asset it belongs to and, when the
  # person knows it, the original principal (for repayment progress).
  #
  # Since the 2026-12-02 redesign a loan can secure several assets (shared collateral) and an asset can have
  # several loans. `allocation_percent` says which part of the loan belongs to this asset. A loan linked to one
  # asset needs no allocation (100%). A shared loan without allocations has an unknown per-asset debt: Metrics
  # then reports the asset's debt and equity as unknown instead of subtracting the whole loan from every asset.
  # Portfolio and net-worth totals count each loan account once, whatever its links.
  class FixedAssetLiability < ActiveRecord::Base
    self.table_name = "finance_fixed_asset_liabilities"

    belongs_to :user
    belongs_to :fixed_asset, class_name: "Finance::FixedAsset", inverse_of: :liability_links
    belongs_to :bank_account, class_name: "Finance::BankAccount"

    validates :bank_account_id, uniqueness: {scope: [:user_id, :fixed_asset_id]}
    validates :original_principal, numericality: {greater_than: 0, less_than: 10**13}, allow_nil: true
    validates :allocation_percent, numericality: {greater_than: 0, less_than_or_equal_to: 100}, allow_nil: true
    validate do
      errors.add(:fixed_asset, :invalid) if fixed_asset && fixed_asset.user_id != user_id
      errors.add(:bank_account, :invalid) if bank_account && (bank_account.user_id != user_id || !bank_account.liability?)
      if allocation_percent && bank_account_id
        others = self.class.where(user_id: user_id, bank_account_id: bank_account_id).where.not(id: id).sum(:allocation_percent)
        errors.add(:allocation_percent, :less_than_or_equal_to, count: 100 - others) if others + allocation_percent > 100
      end
    end

    # The share of the loan that belongs to this asset (0..1), or nil when the loan is shared and no allocation
    # was given. `link_count` is how many assets this loan secures.
    def allocation_share(link_count)
      return allocation_percent.to_d / 100 if allocation_percent
      (link_count <= 1) ? 1.to_d : nil
    end
  end
end
