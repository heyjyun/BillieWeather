module Finance
  # One versioned correction of a closed budget period (NIGHTLY_REVIEW F4 / O4; docs/architecture/budget-engine.md
  # §10). The closed finance_budget_periods row is never edited: this row holds the figures that were in effect
  # before (previous_*), the corrected figures, why, when, and what set it off (`trigger`). Rows are append-only
  # and numbered per period; the highest applied version is the period's effective figures. `applied` is false
  # under the grace-period policy: the difference is on record and changes nothing.
  class BudgetPeriodRestatement < ActiveRecord::Base
    self.table_name = "finance_budget_period_restatements"

    REASONS = %w[late_transactions transaction_corrections reclassification carry_chain].freeze

    belongs_to :budget_period, class_name: "Finance::BudgetPeriod", inverse_of: :restatements
    belongs_to :budget, class_name: "Finance::Budget"
    belongs_to :user

    validates :version, numericality: {only_integer: true, greater_than: 0}
    validates :reason, inclusion: {in: REASONS}
    validates :policy, inclusion: {in: BudgetClosePolicy::MODES}

    before_update { raise ActiveRecord::ReadOnlyRecord, "budget period restatements are append-only" }

    scope :applied, -> { where(applied: true) }
    scope :chronological, -> { order(:version) }

    # Through the schema cache: effective_* asks this for every closed row a page shows.
    def self.available? = connection.schema_cache.data_source_exists?(table_name)

    def describe
      {version: version, reason: reason, policy: policy, applied: applied, at: created_at,
       previous: {spent: previous_spent, carried_in: previous_carried_in, carry_out: previous_carry_out, unconverted_count: previous_unconverted_count},
       corrected: {spent: spent, carried_in: carried_in, carry_out: carry_out, unconverted_count: unconverted_count},
       trigger: trigger}
    end
  end
end
