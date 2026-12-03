module Finance
  # Goal-based budgeting (§6.5): one target per budget. Progress and the contribution schedule live in
  # the budget's method_inputs ("contributed", "contributions", "planned_contribution").
  class BudgetGoal < ActiveRecord::Base
    self.table_name = "finance_budget_goals"

    belongs_to :budget, class_name: "Finance::Budget", inverse_of: :goal
    validates :target_amount, numericality: {greater_than: 0, less_than: 10**13}
    validates :frequency, inclusion: {in: BudgetMethods::GOAL_FREQUENCIES}, allow_nil: true
  end
end
