module BillieCommand
  module Handlers
    # budget.plan_create / budget.plan_create_and_activate: a whole budget plan from a conversation (§9.4/§9.5, §11
    # "Create with Billie") through Finance::BudgetDrafts — the domain API, not reimplemented here:
    #
    #   prepare  → BudgetDrafts#propose(plan): server-side normalization, validation and the method-aware impact
    #              preview (numbers from Finance::BudgetEngine); NO mutation. Its signed proposal token is bound to
    #              the exact plan digest, user, book and deployment.
    #   execute  → BudgetDrafts#confirm(token:, plan:, idempotency_key:, confirmed: true, activate:). Reached only
    #              from Gateway#confirm after the PERSON confirmed this preview (and, for activation, ticked the
    #              explicit acknowledgement), which is what `confirmed: true` attests.
    #   undo     → BudgetDrafts#undo(undo_token): only while the budget is unchanged since.
    #
    # Saving the draft is medium risk; creating it active is high risk with explicit confirmation (registry). A plan
    # that cannot be activated (unknown values, an unbalanced zero-based plan) is refused for activation; it can
    # still be saved as a draft. Language understanding stays in the shared pipeline: this handler only maps typed,
    # validated registry parameters into BudgetDrafts' plan shape.
    class BudgetPlanCreate < Base
      ACTIVATE = "budget.plan_create_and_activate".freeze
      # BudgetDrafts error fields → the registry parameter a clarification asks about.
      FIELDS = {"amount" => "amount", "name" => "name", "method" => "method", "period" => "budget_period", "currency" => "currency",
                "alert_percent" => "alert_percent", "scope" => "category", "goal" => "goal_target_amount", "goal.target_amount" => "goal_target_amount",
                "goal.target_date" => "goal_target_date", "goal.frequency" => "goal_frequency"}.freeze

      def prepare(step, lock: false)
        params = step.params
        activate = step.command.id == ACTIVATE
        raise Refused, "budget_invalid" if params["category"].present? && params["project"].present?
        scope = ""
        if params["category"].present?
          category = resolver.category(params["category"])
          return Outcome.new(clarifications: [clarification("category", "category_unknown", options: resolver.category_options)]) unless category
          scope = "category:#{category}"
        elsif params["project"].present?
          project = user.finance_projects.find_by(id: params["project"])
          return Outcome.new(clarifications: [clarification("project", "project_unknown")]) unless project
          scope = "project:#{project.id}"
        end
        lines = []
        Array(params["lines"]).each do |line|
          resolved = line_for(line)
          return Outcome.new(clarifications: [resolved]) if resolved.key?(:code)
          lines << resolved
        end
        plan = plan_for(params, scope, lines)

        drafts = Finance::BudgetDrafts.new(user)
        result = drafts.propose(plan)
        return refusal_or_question(result.errors) unless result.ok
        if activate && !result.activatable
          raise Refused, (result.warnings.any? { |w| w[:code] == "not_fully_allocated" }) ? "budget_not_balanced" : "budget_not_activatable"
        end

        normalized = result.plan
        label = normalized["name"] || (if project
                                         project.name
                                       else
                                         (category ? category_label(category) : I18n.t("billie_command.cards.all_spending"))
        end)
        status = activate ? "active" : "draft"
        changes = [{field: "amount", before: nil, after: normalized["amount"]}, {field: "method", before: nil, after: normalized["method"]},
          {field: "status", before: nil, after: status}]
        normalized["lines"].each { |line| changes << {field: line["label"], before: nil, after: line["amount"] || (line["percent"] && "#{line["percent"]}%")} }
        card = {type: "change", entity: "budget", label: label, period: normalized["period"], currency: normalized["currency"], changes: changes,
                plan: {method: normalized["method"], status: status, preview: result.preview, warnings: result.warnings, activatable: result.activatable}}
        Outcome.new(card: card,
          operations: [{op: "create", target: {kind: "budget", id: "new", label: label}, before: nil, after: {status: status, plan: normalized}}],
          versions: {"budget:new" => "#{normalized["period"]}:#{scope}"},
          data: {plan: plan, token: result.token, activate: activate, key: SecureRandom.uuid})
      end

      def execute(prepared)
        data = prepared.data
        result = Finance::BudgetDrafts.new(user).confirm(token: data[:token], plan: data[:plan], idempotency_key: data[:key], confirmed: true,
          activate: data[:activate])
        unless result.ok
          raise Refused, case result.code
          when "not_activatable" then "budget_not_activatable"
          when "stale_proposal", "expired" then "stale_plan"
          else "budget_invalid"
          end
        end
        Outcome.new(card: prepared.card.except(:plan).merge(saved: true, budget_id: result.budget.id.to_s, url: url(:finance_budgets)),
          undo: {"undo_token" => result.undo_token})
      end

      def undo(payload)
        raise Conflict unless Finance::BudgetDrafts.new(user).undo(payload["undo_token"]).ok
        {type: "undone", count: 1}
      end

      private

      def plan_for(params, scope, lines)
        goal = {"target_amount" => amount(params["goal_target_amount"]), "target_date" => params["goal_target_date"]&.iso8601,
                "frequency" => params["goal_frequency"]}.compact
        funding = {"income_stability" => params["income_stability"], "expected_income" => amount(params["expected_income"]),
                   "confirmed_funds" => amount(params["confirmed_funds"])}.compact
        {"name" => params["name"], "purpose" => params["purpose"], "method" => params["method"], "period" => params["budget_period"],
         "currency" => params["currency"], "scope" => scope, "amount" => amount(params["amount"]), "alert_percent" => params["alert_percent"]&.to_s,
         "lines" => lines, "goal" => goal.presence, "funding" => funding.presence,
         "assumptions" => params["assumptions"].to_s.split(/\s*;\s*/).reject(&:empty?).presence}.compact
      end

      def amount(value) = value.nil? ? nil : money(value)

      # One plan line, with its category resolved among the person's own categories, or a clarification.
      def line_for(line)
        category = nil
        if line["category"].present?
          category = resolver.category(line["category"])
          return clarification("lines", "category_unknown", options: resolver.category_options, value: line["category"]) unless category
        end
        source = {"kind" => line["source"], "provider" => line["provider"], "retrieved_at" => line["retrieved_at"], "note" => line["note"]}.compact
        {"label" => line["label"], "amount" => line["amount"], "percent" => line["percent"], "kind" => line["kind"], "category" => category,
         "source" => source.presence}.compact
      end

      def refusal_or_question(errors)
        error = errors.first || {}
        field = FIELDS[error[:field].to_s]
        raise Refused, "budget_invalid" unless field
        code = case error[:code]
        when "required" then "missing"
        when "invalid_amount" then "amount_invalid"
        when "taken" then "budget_exists"
        else "value_invalid"
        end
        Outcome.new(clarifications: [clarification(field, code)])
      end
    end
  end
end
