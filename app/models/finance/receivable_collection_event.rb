module Finance
  # Append-only lifecycle timeline for one invoice's collection work: recommendation interactions,
  # collection actions actually executed, payment promises, payment matches and outcome changes.
  # Deliberately does not include prediction_generated/reviewed/confirmed or risk_feedback_submitted —
  # Finance::ReceivablePredictionSnapshot and Finance::ReceivablePredictionFeedback already capture
  # those with typed columns instead of a jsonb payload (see the migration's header comment).
  class ReceivableCollectionEvent < ActiveRecord::Base
    self.table_name = "finance_receivable_collection_events"

    KINDS = %w[
      recommendation_viewed recommendation_accepted recommendation_dismissed
      recommendation_rated_helpful recommendation_rated_not_helpful
      collection_action_executed
      payment_promise_recorded payment_promise_fulfilled payment_promise_missed
      payment_match_suggested payment_match_confirmed payment_match_rejected
      partial_payment_recorded full_payment_recorded
      invoice_disputed invoice_written_off payment_reversed outcome_corrected
      customer_information_corrected
    ].freeze

    # A dismissed or merely-viewed recommendation proves nothing about whether the recommendation was
    # right (spec: "a dismissed recommendation does not prove it was ineffective"). Collection
    # Strategy Learning must never read these as a negative outcome signal.
    NEUTRAL_KINDS = %w[recommendation_viewed recommendation_dismissed].freeze
    SOURCES = %w[user system scheduled_job].freeze

    belongs_to :user
    belongs_to :invoice, class_name: "Finance::ReceivableInvoice"
    belongs_to :customer, class_name: "Finance::ReceivableCustomer"
    belongs_to :prediction_snapshot, class_name: "Finance::ReceivablePredictionSnapshot", optional: true

    validates :kind, inclusion: {in: KINDS}
    validates :source, inclusion: {in: SOURCES}
    validates :occurred_at, :effective_on, presence: true
    validate :same_owner

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :latest_first, -> { order(occurred_at: :desc, id: :desc) }
    scope :of_kind, ->(*kinds) { where(kind: kinds.flatten) }

    # Outcome kinds that confirm a prediction/recommendation/match was right, or correct it (spec §12:
    # feed the existing BAIE learning worker, same mechanism Finance::RecurringMatcher already uses --
    # not a competing learning system, and no LLM call is made here). NEUTRAL_KINDS and purely
    # informational kinds (a plain payment, a write-off) send no signal: a dismissed recommendation
    # proves nothing, and settling money changing hands is not itself a verdict on any estimate.
    LEARNING_CONFIRMATIONS = %w[payment_match_confirmed payment_promise_fulfilled recommendation_accepted recommendation_rated_helpful].freeze
    # payment_reversed: undoing a confirmed match is itself a correction -- it says the earlier
    # "user_review" confirmation signal was wrong, so it must feed a "correction" the same way
    # payment_match_rejected does (audit fix: a reversal used to send no learning signal at all,
    # leaving the original confirmation's evidence uncontradicted forever).
    LEARNING_CORRECTIONS = %w[payment_match_rejected payment_promise_missed invoice_disputed recommendation_rated_not_helpful
      outcome_corrected customer_information_corrected payment_reversed].freeze

    # effective_on defaults to the person's own date at occurred_at, not the UTC date (PWA-039): a match confirmed
    # at 19:30 in Chicago belongs to that day.
    def self.record!(invoice, kind, metadata: {}, occurred_at: Time.current, effective_on: nil,
      source: "user", idempotency_key: nil, prediction_snapshot: nil)
      effective_on ||= invoice.user.finance_today(occurred_at)
      event = create!(user_id: invoice.user_id, invoice: invoice, customer_id: invoice.customer_id, kind: kind, metadata: metadata,
        occurred_at: occurred_at, effective_on: effective_on, source: source, idempotency_key: idempotency_key,
        prediction_snapshot: prediction_snapshot)
      event.feed_learning_signal
      event
    rescue ActiveRecord::RecordNotUnique
      find_by!(user_id: invoice.user_id, idempotency_key: idempotency_key)
    end

    def neutral? = NEUTRAL_KINDS.include?(kind)

    def feed_learning_signal
      if LEARNING_CONFIRMATIONS.include?(kind)
        Finance::LearningScope.for_user(user).record!("user_review")
      elsif LEARNING_CORRECTIONS.include?(kind)
        Finance::LearningScope.for_user(user).record!("correction")
      end
    end

    private

    def same_owner
      errors.add(:invoice, :invalid) if invoice && invoice.user_id != user_id
      errors.add(:customer, :invalid) if customer && customer.user_id != user_id
      errors.add(:prediction_snapshot, :invalid) if prediction_snapshot && prediction_snapshot.user_id != user_id
    end
  end
end
