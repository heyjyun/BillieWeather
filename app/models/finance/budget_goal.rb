module Finance
  class BudgetGoal < ActiveRecord::Base
    self.table_name = "finance_budget_goals"

    belongs_to :budget, class_name: "Finance::Budget", inverse_of: :goal
    validates :target_amount, numericality: {greater_than: 0, less_than: 10**13}
    validates :frequency, inclusion: {in: %w[weekly monthly]}, allow_nil: true
  end
end
