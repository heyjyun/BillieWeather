module Finance
  # An immutable record of a collection prediction as it was shown to a person, preserved so it can
  # later be evaluated against what actually happened. A new prediction never overwrites an old one;
  # `generated_on` (one per invoice per calendar day) is the only thing that keeps this table from
  # growing one row per page view.
  class ReceivablePredictionSnapshot < ActiveRecord::Base
    self.table_name = "finance_receivable_prediction_snapshots"

    RISK_LEVELS = %w[low medium high].freeze
    RISK_BASES = %w[model aging_only].freeze
    CONFIDENCE_LEVELS = %w[insufficient_data low medium high].freeze

    belongs_to :user
    belongs_to :invoice, class_name: "Finance::ReceivableInvoice"
    belongs_to :customer, class_name: "Finance::ReceivableCustomer"
    has_many :feedbacks, class_name: "Finance::ReceivablePredictionFeedback", foreign_key: :prediction_snapshot_id, inverse_of: :prediction_snapshot
    has_many :collection_events, class_name: "Finance::ReceivableCollectionEvent", foreign_key: :prediction_snapshot_id, inverse_of: :prediction_snapshot

    validates :generated_at, :generated_on, :outstanding_amount, :currency, :due_on, :features_version, :scorer_version, presence: true
    validates :risk_level, inclusion: {in: RISK_LEVELS}
    validates :risk_basis, inclusion: {in: RISK_BASES}
    validates :confidence, inclusion: {in: CONFIDENCE_LEVELS}
    %i[probability_30 probability_60 probability_90].each do |column|
      validates column, numericality: {greater_than_or_equal_to: 0, less_than_or_equal_to: 1}, allow_nil: true
    end
    validate :same_owner

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :latest_first, -> { order(generated_at: :desc, id: :desc) }

    # Mature for 30/60/90-day evaluation: enough calendar time has passed since it was generated to
    # judge the matching horizon fairly, so a prediction made yesterday never gets scored on its
    # 90-day forecast before the 90 days are up.
    def mature_for?(horizon_days, as_of: Date.current)
      generated_on + horizon_days <= as_of
    end

    def probability_for(horizon_days)
      case horizon_days
      when 30 then probability_30
      when 60 then probability_60
      when 90 then probability_90
      end
    end

    def readonly? = persisted?

    private

    def same_owner
      errors.add(:invoice, :invalid) if invoice && invoice.user_id != user_id
      errors.add(:customer, :invalid) if customer && customer.user_id != user_id
    end
  end
end
