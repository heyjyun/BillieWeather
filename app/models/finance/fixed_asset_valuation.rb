module Finance
  # What an asset was worth on a date, and where that figure came from. The newest one on or before a day is
  # the asset's value on that day; older ones are its history (and its performance chart).
  class FixedAssetValuation < ActiveRecord::Base
    self.table_name = "finance_fixed_asset_valuations"

    SOURCES = %w[manual appraisal market_estimate purchase_price tax_assessment ai_suggestion other].freeze

    belongs_to :user
    belongs_to :fixed_asset, class_name: "Finance::FixedAsset", inverse_of: :valuations

    validates :valued_on, presence: true
    validates :amount, presence: true, numericality: FixedAsset::MONEY
    validates :source, inclusion: {in: SOURCES}
    validates :note, length: {maximum: 200}
    validate { errors.add(:fixed_asset, :invalid) if fixed_asset && fixed_asset.user_id != user_id }
    validate { errors.add(:valued_on, :in_future) if valued_on && user && valued_on > user.finance_today }
  end
end
