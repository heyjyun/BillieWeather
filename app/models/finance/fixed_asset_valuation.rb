module Finance
  # What an asset was worth on a date, and where that figure came from. The newest *confirmed* one on or before
  # a day is the asset's value on that day; older ones are its history (and its performance chart).
  #
  # Valuation Engine records (2026-12-02): a suggestion from the engine is stored as status "suggested" with its
  # method, range, confidence, comparable count, condition assumptions and evidence, and only becomes the value
  # when the person uses it ("confirmed"). Dismissed suggestions stay as history. A confirmed valuation is never
  # overwritten: a correction is a new confirmed row whose `corrects_id` points at it, and the old row becomes
  # "corrected". `currency` is the original currency of the figure (nil = the asset's currency).
  class FixedAssetValuation < ActiveRecord::Base
    self.table_name = "finance_fixed_asset_valuations"

    SOURCES = %w[manual appraisal market_estimate purchase_price tax_assessment ai_suggestion other].freeze
    STATUSES = %w[confirmed suggested dismissed corrected].freeze
    CONFIDENCES = %w[low medium high].freeze
    # How the figure was reached. Asking prices and completed sales are kept apart on purpose.
    METHODS = %w[user_estimate professional_appraisal completed_sales asking_prices model_estimate book_value purchase_price tax_assessment provider_estimate].freeze

    belongs_to :user
    belongs_to :fixed_asset, class_name: "Finance::FixedAsset", inverse_of: :valuations
    belongs_to :corrected_valuation, class_name: "Finance::FixedAssetValuation", foreign_key: :corrects_id, optional: true

    validates :valued_on, presence: true
    validates :amount, presence: true, numericality: FixedAsset::MONEY
    validates :range_low, :range_high, numericality: FixedAsset::MONEY, allow_nil: true
    validates :source, inclusion: {in: SOURCES}
    validates :status, inclusion: {in: STATUSES}
    validates :confidence, inclusion: {in: CONFIDENCES}, allow_nil: true
    validates :method, inclusion: {in: METHODS}, allow_nil: true
    validates :currency, format: {with: /\A[A-Z]{3}\z/}, allow_nil: true
    validates :comparable_count, numericality: {only_integer: true, greater_than_or_equal_to: 0}, allow_nil: true
    validates :note, length: {maximum: 200}
    validates :condition_assumption, length: {maximum: 200}
    validate { errors.add(:fixed_asset, :invalid) if fixed_asset && fixed_asset.user_id != user_id }
    validate { errors.add(:valued_on, :in_future) if valued_on && user && valued_on > user.finance_today }
    validate { errors.add(:range_high, :invalid) if range_low && range_high && range_low > range_high }
    validate { errors.add(:corrected_valuation, :invalid) if corrected_valuation && corrected_valuation.fixed_asset_id != fixed_asset_id }
    validate { errors.add(:evidence, :invalid) unless evidence.is_a?(Array) }

    # Book value is an accounting figure, never a market value (FixedAssets::Values): no new valuation may copy it.
    validate(on: :create) { errors.add(:method, :invalid) if FixedAssets::Values::NOT_MARKET_METHODS.include?(method) }

    before_validation { self.confirmed_at ||= Time.current if status == "confirmed" }

    # A confirmed market valuation answers the asset's valuation review: the next review date moves on (only when a
    # review interval is set; "manual" keeps no date).
    after_commit :reschedule_review, on: %i[create update], if: -> { confirmed? && saved_change_to_status? || (confirmed? && saved_change_to_id?) }

    scope :confirmed, -> { where(status: "confirmed") }
    scope :suggested, -> { where(status: "suggested") }

    def confirmed? = status == "confirmed"

    def reschedule_review
      asset = fixed_asset
      return unless asset && asset.valuation_refresh != "manual" && FixedAssets::Values.market?(self)
      FixedAssets::ValuationReview.schedule_next!(asset)
    end

    def suggested? = status == "suggested"
  end
end
