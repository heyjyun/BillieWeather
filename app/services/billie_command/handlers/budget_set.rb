module BillieCommand
  module Handlers
    # budget.create / budget.update, delegating the actual persistence to Finance::BudgetActions (the
    # same service Finance::BudgetsController uses) instead of touching Finance::Budget directly - see
    # the integration contract in app/services/finance/budget_actions.rb and
    # docs/architecture/budget-engine.md §7. "create" when no budget exists for that scope and period
    # would update the existing one instead of creating a duplicate (and says so in the preview); undo
    # restores the previous amount or removes the budget it created.
    #
    # Accepts an optional "project" param alongside "category" so a project-scoped budget can be set
    # this way too (BudgetActions always supported it; this handler was hardcoded to category/
    # everything-only before). Not yet reachable from a real conversation until the registry/command
    # definition (app/services/billie_command/registry.rb, claimed by another session as of
    # 2026-12-02) grows a matching "project" param - exercised directly in
    # test/services/billie_command/handlers/budget_handlers_test.rb in the meantime, same as this
    # codebase already does for other handlers waiting on that same claim (see
    # test/services/billie_command/handlers/recurring_handlers_test.rb's comment).
    class BudgetSet < Base
      def prepare(step, lock: false)
        category = nil
        if step.params["category"]
          category = resolver.category(step.params["category"])
          return Outcome.new(clarifications: [clarification("category", "category_unknown", options: resolver.category_options)]) unless category
        end
        project = nil
        if step.params["project"]
          project = user.finance_projects.find_by(id: step.params["project"])
          return Outcome.new(clarifications: [clarification("project", "project_unknown")]) unless project
        end
        period = step.params["budget_period"] || "month"
        scope = user.finance_budgets.where(period: period, category: category, project_id: project&.id)
        scope = scope.lock if lock
        existing = scope.first
        relative = step.params["change_percent"]
        from_spending = relative && existing.nil? && step.params["base"] == "last_month_spending"
        if step.command.id == "budget.update" && existing.nil? && !from_spending
          return Outcome.new(clarifications: [clarification("category", "budget_not_found", options: budget_options)])
        end
        basis = nil
        amount = if step.params["amount"]
          money(step.params["amount"])
        elsif relative
          base, basis = relative_base(existing, category, from_spending)
          return Outcome.new(clarifications: [clarification("amount", "amount_missing")]) unless base
          factor = (step.params["change_direction"] == "decrease") ? 100 - relative : 100 + relative
          raise Refused, "budget_invalid" unless factor.positive?
          money((BigDecimal(base.to_s) * factor / 100).round(2, BigDecimal::ROUND_HALF_UP))
        else
          return Outcome.new(clarifications: [clarification("amount", "missing")])
        end
        label = project ? project.name : (category ? category_label(category) : I18n.t("billie_command.cards.all_spending"))
        scope_string = project ? "project:#{project.id}" : (category ? "category:#{category}" : "")
        card = {type: "change", entity: "budget", label: label, period: period, currency: base_currency,
                changes: [{field: "amount", before: existing && money(existing.amount), after: amount}], basis: basis,
                change: relative && {percent: relative, direction: step.params["change_direction"]}}.compact
        Outcome.new(card: card, operations: [{op: existing ? "update" : "create", target: {kind: "budget", id: existing&.id&.to_s || "new", label: label}, before: existing && {amount: money(existing.amount)}, after: {amount: amount}}],
          versions: existing ? {"budget:#{existing.id}" => version_of(existing)} : {"budget:new" => "#{period}:#{scope_string}"},
          data: {budget_id: existing&.id, period: period, scope: scope_string, amount: amount})
      end

      def execute(prepared)
        data = prepared.data
        # Captured before the update call below overwrites it - prepared.card's "before" is already
        # the pre-execute amount, formatted the same way undo expects to receive it back.
        before_amount = data[:budget_id] && prepared.card[:changes].first[:before]
        result = if data[:budget_id]
          budget_actions.update(data[:budget_id], amount: data[:amount])
        else
          budget_actions.create(scope: data[:scope], period: data[:period], amount: data[:amount])
        end
        raise Refused, "budget_invalid" unless result.ok
        budget = result.budget
        undo = data[:budget_id] ?
          {"budget_id" => budget.id, "amount" => before_amount, "version" => version_of(budget)} :
          {"budget_id" => budget.id, "created" => true, "version" => version_of(budget)}
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_budgets)), undo: undo)
      end

      def undo(payload)
        budget = user.finance_budgets.find_by(id: payload["budget_id"])
        raise Conflict if budget.nil? || version_of(budget) != payload["version"]
        if payload["created"]
          budget_actions.delete(budget.id)
        else
          budget_actions.update(budget.id, amount: payload["amount"].to_s)
        end
        {type: "undone", count: 1}
      end

      private

      def budget_actions = @budget_actions ||= Finance::BudgetActions.new(user)

      # [base amount, basis card] for a relative change: the budget itself, or last month's spending in its category.
      def relative_base(existing, category, from_spending)
        return [existing.amount, {source: "budget", amount: money(existing.amount)}] if existing
        return [nil, nil] unless from_spending
        period = Values.period("period", "last_month", today)
        query = Execution::Validator::Step.new(command: Registry.fetch("spending.query"), params: {"period" => period, "category" => category}.compact, issues: [], ambiguities: [])
        card = SpendingQuery.new(user: user, context: context, resolver: resolver, urls: @urls).run(query).card
        return [nil, nil] unless card && card[:amount]
        [BigDecimal(card[:amount]), {source: "spending.query", period: "last_month", amount: card[:amount], depends_on: "spending.query"}]
      end

      def budget_options
        user.finance_budgets.where(project_id: nil).map { |b| {value: b.category.to_s, label: b.category ? category_label(b.category) : I18n.t("billie_command.cards.all_spending")} }
      end
    end
  end
end
