module BillieCommand
  module Handlers
    class BudgetPlan < Base
      def prepare(step, lock: false)
        params = step.params
        scope = user.finance_budgets
        budget = (lock ? scope.lock : scope).find_by(id: params["budget_id"])
        unless budget
          options = scope.order(:id).map { |b| {value: b.id.to_s, label: "#{b.scope_label || I18n.t("billie_command.cards.all_spending")} (#{b.period})"} }
          return Outcome.new(clarifications: [clarification("budget_id", "budget_not_found", options: options)])
        end

        label = budget.scope_label || I18n.t("billie_command.cards.all_spending")
        changes = preview(step.command.id, params, budget)
        raise Refused, "no_effect" if changes.all? { |change| change[:before] == change[:after] }
        Outcome.new(card: {type: "change", entity: "budget", label: label, currency: base_currency, changes: changes},
          operations: [{op: "update", target: {kind: "budget", id: budget.id.to_s, label: label},
                        before: changes.to_h { |c| [c[:field], c[:before]] }, after: changes.to_h { |c| [c[:field], c[:after]] }}],
          versions: {"budget:#{budget.id}" => version_of(budget)}, data: {intent: step.command.id, id: budget.id, params: params})
      end

      def execute(prepared)
        id, intent, params = prepared.data.values_at(:id, :intent, :params)
        actions = Finance::BudgetActions.new(user)
        result = case intent
        when "budget.allocate" then actions.allocate(id, label: params["label"], amount: params["amount"])
        when "budget.transfer" then actions.transfer(id, from_label: params["from_label"], to_label: params["to_label"], amount: params["amount"])
        when "budget.set_goal"
          budget = user.finance_budgets.find(id)
          actions.set_goal(id, target_amount: params["target_amount"], target_date: params["target_date"] || budget.goal&.target_date, frequency: budget.goal&.frequency)
        end
        raise Refused, "budget_invalid" unless result.ok
        budget = result.budget
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_budgets)), undo: {
          "budget_id" => budget.id, "revision_id" => budget.revisions.first.id, "version" => version_of(budget)
        })
      end

      def undo(payload)
        budget = user.finance_budgets.lock.find_by(id: payload["budget_id"])
        raise Conflict if budget.nil? || version_of(budget) != payload["version"]
        raise Conflict unless Finance::BudgetActions.new(user).undo_command(budget.id, payload["revision_id"]).ok
        {type: "undone", count: 1}
      end

      private

      def preview(intent, params, budget)
        if intent == "budget.set_goal"
          goal = budget.goal
          return [{field: "amount", before: goal && money(goal.target_amount), after: money(params.fetch("target_amount").to_d)},
            {field: "date", before: goal&.target_date&.iso8601, after: params["target_date"] || goal&.target_date&.iso8601}]
        end

        amount = params.fetch("amount").to_d
        if intent == "budget.allocate"
          label = params.fetch("label")
          previous = budget.allocations.find_by(label: label)&.planned_amount
          raise Refused, "budget_invalid" if budget[:method] == "zero_based" && budget.allocations.sum(:planned_amount) - previous.to_d + amount > budget.amount
          return [{field: label, before: previous && money(previous), after: money(amount)}]
        end

        from = budget.allocations.find_by(label: params.fetch("from_label"))
        to = budget.allocations.find_by(label: params.fetch("to_label"))
        raise Refused, "budget_invalid" unless from && to && from != to && amount.positive? && from.planned_amount >= amount
        [{field: from.label, before: money(from.planned_amount), after: money(from.planned_amount - amount)},
          {field: to.label, before: money(to.planned_amount), after: money(to.planned_amount + amount)}]
      end
    end
  end
end
