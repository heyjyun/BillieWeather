module Finance
  class BudgetRevision < ActiveRecord::Base
    self.table_name = "finance_budget_revisions"

    belongs_to :budget, class_name: "Finance::Budget", inverse_of: :revisions
    belongs_to :changed_by, class_name: "User"
  end
end
