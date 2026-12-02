module BillieCommand
  module Handlers
    # budget.query: each budget's status in its current period, delegating to Finance::BudgetActions
    # (the same service Finance::BudgetsController uses) instead of computing it here directly - see
    # the integration contract in app/services/finance/budget_actions.rb.
    class BudgetQuery < Base
      def run(step)
        category = step.params["category"] && resolver.category(step.params["category"])
        rows = Finance::BudgetActions.new(user).query(on: today, category: category)
        items = rows.map do |row|
          budget, status = row[:budget], row[:status]
          {label: budget.scope_label ? category_label(budget.scope_label) : I18n.t("billie_command.cards.all_spending"), period: budget.period,
           amount: money(budget.amount), spent: status[:spent] && money(status[:spent]), state: status[:level]&.to_s, currency: base_currency}
        end
        Outcome.new(card: {type: "list", metric: "budgets", count: items.size, items: items, currency: base_currency, url: url(:finance_budgets)})
      end
    end
  end
end
