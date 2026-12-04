module Finance
  # Data Loop B (docs/architecture/cash-flow-forecast-2.md; see forecast_reconciliation.rb for why P0
  # deferred this): one individually-expected future event behind a Finance::ForecastSnapshot — a
  # recurring rule's upcoming occurrence, or a probability-weighted expected receivable collection
  # from Finance::Receivables::ExpectedCollectionsProvider. Built once, at snapshot-capture time, by
  # Finance::ForecastAssumptionBuilder. A person can confirm or dispute one before or after it
  # matures; Finance::ForecastReconciliation#match_assumptions! marks it "matched" once an actual
  # transaction is found for it. Confirmation/dispute is mutable and withdrawable, like
  # Finance::ForecastFeedback — never a growing log of the same opinion.
  class ForecastAssumption < ActiveRecord::Base
    self.table_name = "finance_forecast_assumptions"

    KINDS = %w[recurring_occurrence expected_collection].freeze
    STATUSES = %w[unconfirmed confirmed disputed matched].freeze
    DISPUTE_REASONS = %w[wont_happen different_amount different_date already_happened other].freeze
    CONFIDENCES = %w[known estimated variable low medium high insufficient_data].freeze

    belongs_to :user
    belongs_to :forecast_snapshot, class_name: "Finance::ForecastSnapshot"
    belongs_to :matched_transaction, class_name: "Finance::Transaction", optional: true

    validates :kind, inclusion: {in: KINDS}
    validates :status, inclusion: {in: STATUSES}
    validates :dispute_reason, inclusion: {in: DISPUTE_REASONS}, allow_nil: true
    validates :confidence, inclusion: {in: CONFIDENCES}, allow_nil: true
    validate :dispute_reason_only_when_disputed
    validate :same_owner

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :active, -> { where(withdrawn_at: nil) }
    scope :unresolved, -> { where(status: %w[unconfirmed]) }

    def disputed? = status == "disputed"

    def confirmed? = status == "confirmed"

    def withdrawn? = withdrawn_at.present?

    def confirm!
      update!(status: "confirmed", confirmed_at: Time.current, disputed_at: nil, dispute_reason: nil, withdrawn_at: nil)
    end

    def dispute!(reason)
      update!(status: "disputed", dispute_reason: reason, disputed_at: Time.current, confirmed_at: nil, withdrawn_at: nil)
    end

    # Returns to "unconfirmed" without losing the audit trail of the prior opinion (withdrawn_at records when).
    def withdraw!
      update!(status: "unconfirmed", withdrawn_at: Time.current, confirmed_at: nil, disputed_at: nil, dispute_reason: nil)
    end

    def match!(transaction)
      update!(status: "matched", matched_transaction_id: transaction.id)
    end

    private

    def dispute_reason_only_when_disputed
      errors.add(:dispute_reason, :invalid) if dispute_reason.present? && status != "disputed"
    end

    def same_owner
      errors.add(:forecast_snapshot, :invalid) if forecast_snapshot && forecast_snapshot.user_id != user_id
      errors.add(:matched_transaction, :invalid) if matched_transaction && matched_transaction.user_id != user_id
    end
  end
end
