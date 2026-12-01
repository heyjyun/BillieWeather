module BillieCommand
  module Handlers
    # budget.query: each budget's status in its current period, computed by Finance::Budget#status_on
    # (the Budgets page's own calculation).
    class BudgetQuery < Base
      def run(step)
        tree = Finance::CategoryTree.new(user)
        month_start = Finance::Book.default_for(user).month_start_day
        budgets = user.finance_budgets.includes(:project).order(:period, :category, :id).to_a
        if step.params["category"]
          category = resolver.category(step.params["category"])
          budgets = budgets.select { |budget| budget.category == category }
        end
        items = budgets.map do |budget|
          status = budget.status_on(today, month_start: month_start, tree: tree)
          {label: budget.scope_label ? category_label(budget.scope_label) : I18n.t("billie_command.cards.all_spending"), period: budget.period,
           amount: money(budget.amount), spent: status[:spent] && money(status[:spent]), state: status[:state]&.to_s, currency: base_currency}
        end
        Outcome.new(card: {type: "list", metric: "budgets", count: items.size, items: items, currency: base_currency, url: url(:finance_budgets)})
      end
    end
  end
end
