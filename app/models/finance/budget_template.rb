module Finance
  class BudgetTemplate < ActiveRecord::Base
    self.table_name = "finance_budget_templates"
    belongs_to :user

    validates :name, presence: true, length: {maximum: 100}
    validates :description, length: {maximum: 500}, allow_nil: true
    validates :recommended_method, inclusion: {in: Domain::BUDGET_METHODS}
    validates :recommended_period, inclusion: {in: Domain::BUDGET_PERIODS}

    def self.from_budget(budget)
      scope = if budget.project_id
        "project:#{budget.project_id}"
      elsif budget.category.present?
        "category:#{budget.category}"
      else
        ""
      end
      new(user: budget.user, category: "custom", recommended_method: budget[:method], recommended_period: budget.period,
        recommended_scope: {scope: scope, amount: budget.amount.to_s("F"), alert_percent: budget.alert_percent})
    end

    def draft
      recommended_scope.slice("scope", "amount", "alert_percent").merge("period" => recommended_period, "planning_method" => recommended_method)
    end
  end
end
