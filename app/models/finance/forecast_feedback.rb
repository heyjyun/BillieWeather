module Finance
  # A person's standing opinion on one forecast snapshot ("Does this forecast match your
  # expectations?"). Unlike Finance::ReceivablePredictionFeedback, this is mutable by design: the
  # owner's spec asks explicitly that a person can change or withdraw their feedback, so confirming,
  # changing or withdrawing updates this one row rather than appending a new one. It is a subjective
  # satisfaction signal only — see Finance::ForecastOutcome for anything that claims to measure
  # accuracy against actually observed results.
  class ForecastFeedback < ActiveRecord::Base
    self.table_name = "finance_forecast_feedbacks"

    RATINGS = %w[looks_right too_optimistic too_conservative missing_something].freeze
    REASONS = %w[
      income_incorrect expenses_missing timing_incorrect balances_inaccurate
      recurring_incorrect one_time_distorted other
    ].freeze
    EXPLANATION_LIMIT = 1000

    belongs_to :user
    belongs_to :forecast_snapshot, class_name: "Finance::ForecastSnapshot"

    validates :rating, inclusion: {in: RATINGS}
    validates :explanation, length: {maximum: EXPLANATION_LIMIT}
    validate :reasons_are_known
    validate :reasons_only_on_disagreement
    validate :same_owner

    before_validation { self.reasons = Array(reasons).map(&:to_s) }

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :active, -> { where(withdrawn_at: nil) }

    def withdrawn? = withdrawn_at.present?

    def withdraw! = update!(withdrawn_at: Time.current)

    private

    def reasons_are_known
      errors.add(:reasons, :invalid) unless reasons.all? { |reason| REASONS.include?(reason) }
    end

    def reasons_only_on_disagreement
      errors.add(:reasons, :invalid) if rating == "looks_right" && reasons.present?
    end

    def same_owner
      errors.add(:forecast_snapshot, :invalid) if forecast_snapshot && forecast_snapshot.user_id != user_id
    end
  end
end
