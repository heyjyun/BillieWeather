module Finance
  # One period instance of a budget (Budget spec §7 "recurring budgets must retain historical period records",
  # §13 history). A closed row is immutable history: its plan, carry, actuals and per-line results at close.
  # New periods append rows; nothing overwrites a closed one. Unique (budget_id, starts_on) makes closing and
  # rollover idempotent. Table: finance_budget_periods (docs/handoff/budget-engine/migrations).
  #
  # A later correction is a Finance::BudgetPeriodRestatement row, never an edit: `spent`, `carried_in` and
  # `carry_out` here are always the figures of the day the period closed, and effective_* are what counts now
  # (the latest applied restatement, else the original). `basis` is the definition the period was measured with
  # (scope, rollover policy, currency), which a re-measurement uses; it is not a recorded figure, and it follows
  # category renames (Finance::BudgetCategoryReferences).
  class BudgetPeriod < ActiveRecord::Base
    self.table_name = "finance_budget_periods"

    belongs_to :budget, class_name: "Finance::Budget"
    belongs_to :user
    has_many :restatements, -> { order(:version) }, class_name: "Finance::BudgetPeriodRestatement", inverse_of: :budget_period

    validates :starts_on, presence: true
    validates :status, inclusion: {in: %w[open closed]}
    validates :planned_amount, numericality: {greater_than_or_equal_to: 0, less_than: 10**13}
    validate :same_owner
    validate :closed_rows_are_immutable, on: :update

    scope :closed, -> { where(status: "closed") }
    scope :chronological, -> { order(:starts_on) }

    def self.available? = connection.schema_cache.data_source_exists?(table_name)

    def closed? = status == "closed"
    def window = {from: starts_on, to: ends_on}
    def available = [planned_amount + carried_in, 0.to_d].max

    def self.restatable? = column_names.include?("basis") && BudgetPeriodRestatement.available?

    # The latest restatement that counts, or nil when the period stands as it closed.
    def effective_restatement
      return nil unless self.class.restatable?
      restatements.loaded? ? restatements.select(&:applied).last : restatements.applied.last
    end

    def effective_spent = (effective_restatement&.spent || spent).to_d
    def effective_carried_in = (effective_restatement&.carried_in || carried_in).to_d
    def effective_carry_out = (effective_restatement&.carry_out || carry_out).to_d
    def effective_unconverted_count = effective_restatement&.unconverted_count || unconverted_count

    private

    def same_owner
      errors.add(:budget, :invalid) if budget && budget.user_id != user_id
    end

    def closed_rows_are_immutable
      errors.add(:base, :immutable) if status_was == "closed" && changed?
    end
  end
end
