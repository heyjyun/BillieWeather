module Finance
  # One period instance of a budget (Budget spec §7 "recurring budgets must retain historical period records",
  # §13 history). A closed row is immutable history: its plan, carry, actuals and per-line results at close.
  # New periods append rows; nothing overwrites a closed one. Unique (budget_id, starts_on) makes closing and
  # rollover idempotent. Table: finance_budget_periods (docs/handoff/budget-engine/migrations).
  class BudgetPeriod < ActiveRecord::Base
    self.table_name = "finance_budget_periods"

    belongs_to :budget, class_name: "Finance::Budget"
    belongs_to :user

    validates :starts_on, presence: true
    validates :status, inclusion: {in: %w[open closed]}
    validates :planned_amount, numericality: {greater_than_or_equal_to: 0, less_than: 10**13}
    validate :same_owner
    validate :closed_rows_are_immutable, on: :update

    scope :closed, -> { where(status: "closed") }
    scope :chronological, -> { order(:starts_on) }

    def self.available? = connection.data_source_exists?(table_name)

    def closed? = status == "closed"
    def window = {from: starts_on, to: ends_on}
    def available = [planned_amount + carried_in, 0.to_d].max

    private

    def same_owner
      errors.add(:budget, :invalid) if budget && budget.user_id != user_id
    end

    def closed_rows_are_immutable
      errors.add(:base, :immutable) if status_was == "closed" && changed?
    end
  end
end
