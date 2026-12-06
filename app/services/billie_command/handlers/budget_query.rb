module BillieCommand
  module Handlers
    # budget.query: each budget's status in its current period, delegating to Finance::BudgetActions
    # (the same service Finance::BudgetsController uses) instead of computing it here directly - see
    # the integration contract in app/services/finance/budget_actions.rb.
    class BudgetQuery < Base
      def run(step)
        if step.params["category"].present?
          resolution = resolver.category_resolution(step.params["category"])
          unless resolution.found?
            options = resolution.options.presence || resolver.category_options
            return Outcome.new(clarifications: [clarification("category", "category_unknown", options: options)])
          end
          category = resolution.value
        end
        rows = Finance::BudgetActions.new(user).query(on: today, category: category)
        # S4 (§12): only active budgets are monitored. Drafts, scheduled, paused, completed and archived budgets are
        # listed with their lifecycle and never with a spending state, so none is reported as live or over budget.
        rows = rows.each_with_index.sort_by { |row, index| [row[:monitored] ? 0 : 1, index] }.map(&:first)
        items = rows.map do |row|
          budget, status = row[:budget], row[:status]
          item = {label: budget.scope_label ? category_label(budget.scope_label) : I18n.t("billie_command.cards.all_spending"), period: budget.period,
                  amount: money(budget.amount), lifecycle: row[:lifecycle], monitored: row[:monitored], currency: base_currency}
          row[:monitored] ? item.merge(spent: status[:spent] && money(status[:spent]), state: status[:level]&.to_s) : item
        end
        Outcome.new(card: {type: "list", metric: "budgets", count: items.size, active_count: items.count { |item| item[:monitored] }, items: items,
                           currency: base_currency, url: url(:finance_budgets)})
      end
    end
  end
end
