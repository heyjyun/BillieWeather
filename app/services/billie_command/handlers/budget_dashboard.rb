module BillieCommand
  module Handlers
    # budget.dashboard (read): the method-specific dashboard of ONE budget (§14/§16) from
    # Finance::BudgetActions#dashboard (Budget#method_status), the same numbers the Budgets page shows. Every amount
    # comes from the Budget Engine; nothing is computed here. A budget that is not active carries its lifecycle and
    # no spending state (§12: only active budgets are monitored). The budget's own period is `budget_period`: a card's
    # `period` key is reserved for a period filter (Conversation::Store.answer_facts reads it as a hash).
    class BudgetDashboard < Base
      ROW_KEYS = %i[lines envelopes allocations shares].freeze

      def run(step)
        budget = user.finance_budgets.find_by(id: step.params["budget_id"])
        unless budget
          options = user.finance_budgets.order(:id).map { |b| {value: b.id.to_s, label: "#{label_of(b)} (#{b.period})"} }
          return Outcome.new(clarifications: [clarification("budget_id", "budget_not_found", options: options)])
        end
        status = Finance::BudgetActions.new(user).dashboard(budget.id, on: today)
        monitored = budget.status == "active"
        rows = ROW_KEYS.lazy.map { |key| status[key] }.find { |value| value.is_a?(Array) && value.first.is_a?(Hash) } || []
        items = rows.map do |row|
          item = {label: row[:label].to_s, amount: amount(row[:planned] || row[:allocated] || row[:amount]), currency: budget.planning_currency}
          monitored ? item.merge(spent: amount(row[:actual] || row[:spent]), state: row[:level]&.to_s) : item
        end
        card = {type: "list", metric: "budget_dashboard", label: label_of(budget), method: budget.planning_method, lifecycle: budget.status,
                monitored: monitored, budget_period: budget.period, amount: money(budget.amount), currency: budget.planning_currency,
                count: items.size, items: items, url: url(:finance_budgets)}
        card[:state] = status[:level]&.to_s if monitored
        Outcome.new(card: card)
      end

      private

      def amount(value) = value.nil? ? nil : money(value)

      def label_of(budget) = budget.name.presence || budget.scope_label || I18n.t("billie_command.cards.all_spending")
    end
  end
end
