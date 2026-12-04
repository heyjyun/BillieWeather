module Finance
  # An immutable record of a cash-flow forecast as it was actually shown to a person, preserved so it
  # can later be evaluated against what actually happened (docs/architecture/cash-flow-forecast-2.md
  # §Data Loop C). A new forecast never overwrites an old one; the unique index on (user, day, horizon,
  # engine, scenario adjustments) is what keeps this table from growing one row per page view.
  class ForecastSnapshot < ActiveRecord::Base
    self.table_name = "finance_forecast_snapshots"

    ENGINES = Finance::CashFlowForecast::ENGINES
    DATA_READINESS = %w[ready partial outdated insufficient].freeze

    belongs_to :user
    has_one :feedback, class_name: "Finance::ForecastFeedback", foreign_key: :forecast_snapshot_id, inverse_of: :forecast_snapshot
    has_one :outcome, class_name: "Finance::ForecastOutcome", foreign_key: :forecast_snapshot_id, inverse_of: :forecast_snapshot
    # Data Loop B: the individually-confirmable/disputable future events behind this snapshot.
    has_many :forecast_assumptions, class_name: "Finance::ForecastAssumption", foreign_key: :forecast_snapshot_id, inverse_of: :forecast_snapshot

    validates :generated_at, :generated_on, :days, :requested_engine, :method, :currency, :data_readiness, presence: true
    validates :days, numericality: {only_integer: true, greater_than_or_equal_to: 1, less_than_or_equal_to: 90}
    validates :requested_engine, :method, inclusion: {in: ENGINES}
    validates :data_readiness, inclusion: {in: DATA_READINESS}

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :latest_first, -> { order(generated_at: :desc, id: :desc) }
    # Eligible for a reconciliation pass: the forecast's own horizon has started to elapse (there is at
    # least one day to check actual results against) and it has no outcome yet, or its outcome is not
    # yet in a terminal state. Finance::ForecastReconciliation does the actual eligibility/maturity
    # judgment per horizon day; this scope only narrows the candidate set cheaply in SQL.
    scope :needing_reconciliation, ->(as_of: Date.current) {
      left_joins(:outcome).where("finance_forecast_snapshots.generated_on <= ?", as_of)
        .where("finance_forecast_outcomes.id IS NULL OR finance_forecast_outcomes.state IN ('pending', 'partially_observed')")
    }

    def readonly? = persisted?

    def ending_on = generated_on + days

    def mature_for?(as_of: Date.current) = ending_on <= as_of
  end
end
