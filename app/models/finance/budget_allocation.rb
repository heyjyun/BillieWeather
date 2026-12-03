module Finance
  # One planned line of a budget: a category line (§6.1), an envelope (§6.2) or a zero-based line
  # (§6.4). `category` links the line to the category subtree whose spending counts against it; `kind`
  # (zero-based) says whether the line is spending, savings, debt repayment or a reserve.
  class BudgetAllocation < ActiveRecord::Base
    self.table_name = "finance_budget_allocations"

    belongs_to :budget, class_name: "Finance::Budget", inverse_of: :allocations
    validates :label, presence: true, length: {maximum: 100}
    validates :planned_amount, numericality: {greater_than_or_equal_to: 0, less_than: 10**13}
    validates :kind, inclusion: {in: BudgetMethods::ZERO_BASED_KINDS}, allow_nil: true
    validates :category, length: {maximum: 100}, allow_nil: true
  end
end
