module BillieCommand
  module Handlers
    # budget.delete through the Budget Engine's own action service (Finance::BudgetActions#delete, which writes the same
    # audit event as the Budgets page); nothing here touches Finance::Budget's rules. Risk "high": the person explicitly
    # acknowledges the deletion. Undo recreates the budget with its scope, period, amount and alert threshold
    # (BudgetActions#create), refused if a budget for that scope and period exists again by then.
    class BudgetDelete < Base
      def prepare(step, lock: false)
        category = nil
        if step.params["category"]
          category = resolver.category(step.params["category"])
          return Outcome.new(clarifications: [clarification("category", "category_unknown", options: resolver.category_options)]) unless category
        end
        scope = user.finance_budgets.where(category: category, project_id: nil)
        scope = scope.where(period: step.params["budget_period"]) if step.params["budget_period"]
        scope = scope.lock if lock
        budgets = scope.to_a
        return Outcome.new(clarifications: [clarification("category", "budget_not_found", options: budget_options)]) if budgets.empty?
        return Outcome.new(clarifications: [clarification("budget_period", "ambiguous", options: budgets.map { |b| {value: b.period, label: b.period} })]) if budgets.size > 1
        budget = budgets.first
        label = category ? category_label(category) : I18n.t("billie_command.cards.all_spending")
        Outcome.new(card: {type: "change", entity: "budget", label: label, period: budget.period, currency: base_currency, changes: [{field: "amount", before: money(budget.amount), after: nil}]},
          operations: [{op: "delete", target: {kind: "budget", id: budget.id.to_s, label: label}, before: {amount: money(budget.amount)}, after: nil}],
          versions: {"budget:#{budget.id}" => version_of(budget)}, data: {budget_id: budget.id})
      end

      def execute(prepared)
        budget = user.finance_budgets.find(prepared.data[:budget_id])
        snapshot = {"period" => budget.period, "category" => budget.category, "amount" => money(budget.amount), "alert_percent" => budget.alert_percent}
        snapshot["plan"] = budget.attributes.slice("method", "name", "purpose", "status", "currency", "view_preference", "method_inputs")
        snapshot["lines"] = budget.allocations.map { |row| row.attributes.slice("label", "kind", "category", "position", "planned_amount") }
        snapshot["goal"] = budget.goal&.attributes&.slice("target_amount", "target_date", "frequency")
        snapshot["history"] = budget.revisions.reorder(:id).map { |row| row.attributes.slice("snapshot", "reason", "created_at") }
        Finance::BudgetActions.new(user).delete(budget.id)
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_budgets)), undo: snapshot)
      end

      def undo(payload)
        raise Conflict if user.finance_budgets.where(period: payload["period"], category: payload["category"], project_id: nil).exists?
        scope = payload["category"] ? "category:#{payload["category"]}" : ""
        result = Finance::BudgetActions.new(user).create(scope: scope, period: payload["period"], amount: payload["amount"], alert_percent: payload["alert_percent"])
        raise Conflict unless result.ok
        budget = result.budget
        budget.update!(payload.fetch("plan", {}).slice("method", "name", "purpose", "status", "currency", "view_preference", "method_inputs"))
        payload.fetch("lines", []).each { |line| budget.allocations.create!(line.slice("label", "kind", "category", "position", "planned_amount")) }
        budget.create_goal!(payload["goal"].slice("target_amount", "target_date", "frequency")) if payload["goal"]
        payload.fetch("history", []).each do |revision|
          budget.revisions.create!(revision.slice("snapshot", "reason", "created_at").merge(changed_by: user))
        end
        {type: "undone", count: 1}
      end

      private

      def budget_options
        user.finance_budgets.where(project_id: nil).map { |b| {value: b.category.to_s, label: b.category ? category_label(b.category) : I18n.t("billie_command.cards.all_spending")} }
      end
    end
  end
end
