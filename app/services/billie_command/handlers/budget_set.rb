module BillieCommand
  module Handlers
    # budget.create / budget.update on Finance::Budget, with the same audit event as the Budgets page.
    # "create" when no budget exists for that scope and period would update the existing one instead of
    # creating a duplicate (and says so in the preview); undo restores the previous amount or removes
    # the budget it created.
    class BudgetSet < Base
      def prepare(step, lock: false)
        category = nil
        if step.params["category"]
          category = resolver.category(step.params["category"])
          return Outcome.new(clarifications: [clarification("category", "category_unknown", options: resolver.category_options)]) unless category
        end
        period = step.params["budget_period"] || "month"
        scope = user.finance_budgets.where(period: period, category: category, project_id: nil)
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
        label = category ? category_label(category) : I18n.t("billie_command.cards.all_spending")
        card = {type: "change", entity: "budget", label: label, period: period, currency: base_currency,
                changes: [{field: "amount", before: existing && money(existing.amount), after: amount}], basis: basis,
                change: relative && {percent: relative, direction: step.params["change_direction"]}}.compact
        Outcome.new(card: card, operations: [{op: existing ? "update" : "create", target: {kind: "budget", id: existing&.id&.to_s || "new", label: label}, before: existing && {amount: money(existing.amount)}, after: {amount: amount}}],
          versions: existing ? {"budget:#{existing.id}" => version_of(existing)} : {"budget:new" => "#{period}:#{category}"},
          data: {budget_id: existing&.id, period: period, category: category, amount: amount})
      end

      def execute(prepared)
        data = prepared.data
        if data[:budget_id]
          budget = user.finance_budgets.find(data[:budget_id])
          before = budget.amount
          budget.update!(amount: data[:amount])
          audit("update", budget, {"amount" => money(before)}, {"amount" => data[:amount]})
          undo = {"budget_id" => budget.id, "amount" => money(before), "version" => version_of(budget)}
        else
          budget = user.finance_budgets.create!(period: data[:period], category: data[:category], amount: data[:amount])
          audit("create", budget, {}, {"period" => budget.period, "category" => budget.category, "amount" => data[:amount]})
          undo = {"budget_id" => budget.id, "created" => true, "version" => version_of(budget)}
        end
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_budgets)), undo: undo)
      rescue ActiveRecord::RecordInvalid
        raise Refused, "budget_invalid"
      end

      def undo(payload)
        budget = user.finance_budgets.find_by(id: payload["budget_id"])
        raise Conflict if budget.nil? || version_of(budget) != payload["version"]
        if payload["created"]
          audit("delete", budget, {"amount" => money(budget.amount)}, {})
          budget.destroy!
        else
          before = money(budget.amount)
          budget.update!(amount: payload["amount"])
          audit("update", budget, {"amount" => before}, {"amount" => payload["amount"]})
        end
        {type: "undone", count: 1}
      end

      private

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

      def audit(action, budget, before, after)
        Finance::AuditEvent.record!(user: user, action: action, subject: budget, summary: budget.scope_label || "total", changes: {"before" => before, "after" => after})
      end
    end
  end
end
