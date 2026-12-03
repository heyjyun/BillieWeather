module Finance
  # A person's verdict on one specific prediction snapshot ("Does this prediction look right?").
  # This is subjective and never proves the prediction right or wrong on its own (see
  # Finance::Receivables::Evaluation, which only trusts actually observed payment outcomes) — it is
  # a labeled disagreement/agreement signal for calibration and for surfacing to the person reviewing
  # the invoice later. Immutable: a changed mind is a new row, not an edit.
  class ReceivablePredictionFeedback < ActiveRecord::Base
    self.table_name = "finance_receivable_prediction_feedbacks"

    VERDICTS = %w[looks_right too_high too_low].freeze
    REASONS = %w[
      customer_usually_late payment_promised financial_difficulty disputed
      customer_info_incorrect already_paid other
    ].freeze
    NOTE_LIMIT = 500

    belongs_to :user
    belongs_to :invoice, class_name: "Finance::ReceivableInvoice"
    belongs_to :prediction_snapshot, class_name: "Finance::ReceivablePredictionSnapshot"

    validates :verdict, inclusion: {in: VERDICTS}
    validates :note, length: {maximum: NOTE_LIMIT}
    validate :reasons_are_known
    validate :reasons_only_on_disagreement
    validate :same_owner

    before_validation { self.reasons = Array(reasons).map(&:to_s) }
    # Feeds the existing BAIE learning worker (spec §12), same mechanism Finance::RecurringMatcher
    # already uses for its own confirm/correct signals: agreement confirms the current model,
    # disagreement is a correction. No LLM call is made here.
    after_create { Finance::LearningScope.for_user(user).record!((verdict == "looks_right") ? "user_review" : "correction") }

    scope :for_user, ->(user) { where(user_id: user.id) }

    def readonly? = persisted?

    private

    def reasons_are_known
      errors.add(:reasons, :invalid) unless reasons.all? { |reason| REASONS.include?(reason) }
    end

    def reasons_only_on_disagreement
      errors.add(:reasons, :invalid) if verdict == "looks_right" && reasons.present?
    end

    def same_owner
      errors.add(:invoice, :invalid) if invoice && invoice.user_id != user_id
      errors.add(:prediction_snapshot, :invalid) if prediction_snapshot && prediction_snapshot.user_id != user_id
    end
  end
end
