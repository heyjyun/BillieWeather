module Finance
  # What actually happened, compared against one forecast snapshot (docs/architecture/
  # cash-flow-forecast-2.md §Data Loop C/§Error attribution). Computed and updated by
  # Finance::ForecastReconciliation only — never written to directly from a controller. Updated in
  # place as more actual data arrives (incremental reconciliation) until it reaches a terminal state;
  # see STATES for what each one means.
  class ForecastOutcome < ActiveRecord::Base
    self.table_name = "finance_forecast_outcomes"

    # pending: the horizon hasn't started elapsing yet, nothing to compare.
    # partially_observed: some but not all of the horizon has usable transaction coverage.
    # verified: the full horizon has usable transaction coverage; the error figures are final.
    # ambiguous: coverage exists but the result could not be classified with confidence (reserved for
    #   future matching logic; the deterministic reconciler below does not currently produce this state).
    # insufficient_data: no usable transaction coverage at all since the snapshot was generated.
    STATES = %w[pending partially_observed verified ambiguous insufficient_data].freeze
    TERMINAL_STATES = %w[verified insufficient_data].freeze
    ERROR_CAUSES = %w[
      missing_account_data unexpected_income unexpected_expense payment_delay payment_amount_difference
      incorrect_recurring_pattern one_time_transaction_distortion seasonal_variation currency_movement
      model_estimation_error unknown_cause
    ].freeze

    belongs_to :user
    belongs_to :forecast_snapshot, class_name: "Finance::ForecastSnapshot"

    validates :state, inclusion: {in: STATES}
    validates :horizon_days, numericality: {only_integer: true, greater_than_or_equal_to: 1, less_than_or_equal_to: 90}
    validate :error_causes_are_known
    validate :same_owner

    before_validation { self.error_causes = Array(error_causes).map(&:to_s) }

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :verified, -> { where(state: "verified") }

    def terminal? = TERMINAL_STATES.include?(state)

    private

    def error_causes_are_known
      errors.add(:error_causes, :invalid) unless error_causes.all? { |cause| ERROR_CAUSES.include?(cause) }
    end

    def same_owner
      errors.add(:forecast_snapshot, :invalid) if forecast_snapshot && forecast_snapshot.user_id != user_id
    end
  end
end
