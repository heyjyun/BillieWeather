module Finance
  class BudgetAllocation < ActiveRecord::Base
    self.table_name = "finance_budget_allocations"

    belongs_to :budget, class_name: "Finance::Budget", inverse_of: :allocations
    validates :label, presence: true, length: {maximum: 100}
    validates :planned_amount, numericality: {greater_than_or_equal_to: 0, less_than: 10**13}
  end
end
