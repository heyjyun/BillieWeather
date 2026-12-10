module BillieCommand
  module Handlers
    # Plan edits of ONE existing budget, method-aware under the Finance::BudgetActions contract (7fb59e51): every
    # write goes through a public BudgetActions method, which re-validates the plan for the budget's own method and
    # refuses contradictions (a zero-based plan over-allocated, shares above 100%, ...). This handler only previews,
    # binds the preview to the budget's version, and undoes through BudgetActions again.
    #
    # Method fit (§6): an operation the budget's method does not support is never sent to BudgetActions to be refused;
    # it becomes a clarification instead —
    #   * allocate on a "simple" budget (a spending limit has no lines): "plan it by category, envelopes or zero-based?"
    #     The answer is the step's `method` parameter; the confirmed change then allocates the line AND switches the
    #     method (BudgetActions#allocate, then #change_method) in the one confirmed transaction, undone together.
    #   * any other op on a budget whose method does not support it: "which budget?" offering only budgets that do.
    #
    # Amounts (S5): one strict parser, BillieCommand::Values.decimal (no exponents, no signs, no malformed groups, at
    # most 2 decimals), produces the value the preview shows AND the canonical string executed, so the preview and
    # the saved change can never disagree.
    class BudgetPlan < Base
      SWITCHABLE = %w[category envelope zero_based].freeze
      AMOUNT_PARAMS = %w[amount target_amount].freeze

      def prepare(step, lock: false)
        params = step.params
        intent = step.command.id
        scope = user.finance_budgets
        budget = (lock ? scope.lock : scope).find_by(id: params["budget_id"])
        return Outcome.new(clarifications: [clarification("budget_id", "budget_not_found", options: budget_options(scope))]) unless budget

        amounts = {}
        AMOUNT_PARAMS.each do |name|
          next unless params.key?(name)
          amounts[name] = strict_amount(name, params[name])
          return Outcome.new(clarifications: [amounts[name]]) if amounts[name].is_a?(Hash)
        end

        switch = method_switch(budget, intent, params)
        return Outcome.new(clarifications: [switch]) if switch.is_a?(Hash)
        unless switch || supports?(budget, intent)
          others = budget_options(scope.where.not(id: budget.id).select { |candidate| supports?(candidate, intent) })
          return Outcome.new(clarifications: [clarification("budget_id", unsupported_code(intent), options: others, value: budget.planning_method)])
        end

        category = nil
        if params["category"].present?
          category = resolver.category(params["category"])
          return Outcome.new(clarifications: [clarification("category", "category_unknown", options: resolver.category_options)]) unless category
        end
        changes = preview(intent, params, budget, amounts, switch)
        return changes if changes.is_a?(Outcome)
        raise Refused, "no_effect" if changes.all? { |change| change[:before] == change[:after] }

        label = budget_label(budget)
        versions = {"budget:#{budget.id}" => version_of(budget)}
        if %w[budget.set_envelope_rollover budget.remove_allocation].include?(intent)
          versions["budget_period:#{budget.id}"] = envelope_period(budget).iso8601
        end
        Outcome.new(card: {type: "change", entity: "budget", label: label, currency: base_currency, changes: changes},
          operations: [{op: "update", target: {kind: "budget", id: budget.id.to_s, label: label},
                        before: changes.to_h { |c| [c[:field], c[:before]] }, after: changes.to_h { |c| [c[:field], c[:after]] }}],
          versions: versions,
          data: {intent: intent, id: budget.id, params: params.except(*AMOUNT_PARAMS).merge(amounts.transform_values { |v| money(v) }),
                 switch: switch, category: category, before: undo_state(intent, params, budget)})
      end

      def execute(prepared)
        id, intent, params, switch, category = prepared.data.values_at(:id, :intent, :params, :switch, :category)
        result = nil
        Finance::Budget.transaction do
          result = perform(id, intent, params, category, switch)
          raise ActiveRecord::Rollback unless result.ok
          if switch
            result = actions.change_method(id, method: switch)
            raise ActiveRecord::Rollback unless result.ok
          end
        end
        raise Refused, "budget_invalid" unless result.ok
        budget = user.finance_budgets.find(id)
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_budgets)),
          undo: undo_payload(intent, budget, prepared.data[:before], switch, params))
      end

      def undo(payload)
        budget = user.finance_budgets.lock.find_by(id: payload["budget_id"])
        raise Conflict if budget.nil? || version_of(budget) != payload["version"]
        ok = false
        Finance::Budget.transaction do
          ok = revert(budget, payload)
          raise ActiveRecord::Rollback unless ok
        end
        raise Conflict unless ok
        {type: "undone", count: 1}
      end

      private

      def actions = @actions ||= Finance::BudgetActions.new(user)

      def month_start = @month_start ||= Finance::Book.default_for(user).month_start_day

      def envelope_period(budget) = budget.period_window(today, month_start).fetch(:from)

      def envelope_rollover_state(budget, label)
        period = envelope_period(budget)
        {"rollover" => budget.envelope_rollover_for(period, month_start)[label], "rollover_period" => period.iso8601}
      end

      # The single amount parser for preview and execution (S5): a clarification hash when the text is not a
      # plain positive amount.
      def strict_amount(name, raw)
        Values.decimal(name, raw)
      rescue Values::Invalid => error
        clarification(name, error.code)
      end

      # Which ops each method supports: the predicates of Finance::BudgetActions itself (its refusal rules), so
      # the preview and the write can never disagree about method fit.
      def supports?(budget, intent)
        case intent
        when "budget.allocate" then budget.planning_method != "simple" && predicate(:line_method?, budget)
        when "budget.transfer", "budget.remove_allocation" then predicate(:line_method?, budget)
        when "budget.apply_percentage_preset", "budget.set_funding_basis" then predicate(:percentage_budget?, budget)
        when "budget.set_envelope_rollover" then predicate(:envelope_budget?, budget)
        when "budget.set_components" then budget.planning_method == "hybrid"
        when "budget.set_limit" then budget.planning_method == "hybrid" && budget.components.include?("simple")
        when "budget.record_contribution" then budget.goal.present?
        else true
        end
      end

      def predicate(name, budget) = actions.__send__(name, budget)

      def unsupported_code(intent)
        (intent == "budget.record_contribution") ? "budget_goal_missing" : "budget_method_unsupported"
      end

      # nil (no switch), the method to switch to, or a clarification. Only allocate offers a switch: a simple
      # budget becomes a planned one with its first line.
      def method_switch(budget, intent, params)
        return nil unless intent == "budget.allocate" && budget.planning_method == "simple"
        choices = switch_choices(budget, params)
        wanted = params["method"]
        return wanted if wanted && choices.include?(wanted)
        clarification("method", "budget_method_switch", options: choices.map { |m| {value: m, label: m} }, value: budget.planning_method)
      end

      # The methods a simple budget can become with this one line, without leaving an active budget incomplete.
      def switch_choices(budget, params)
        label = params["label"].to_s.strip
        SWITCHABLE.select do |method|
          next true unless %w[scheduled active].include?(budget.status)
          case method
          when "category" then params["category"].present? || category_tree.include?(label)
          when "zero_based"
            amount = begin
              Values.decimal("amount", params["amount"])
            rescue
              nil
            end
            amount && budget.allocations.where.not(label: label).sum(:planned_amount) + amount == budget.amount
          else true
          end
        end
      end

      def preview(intent, params, budget, amounts, switch)
        amount = amounts["amount"]
        case intent
        when "budget.set_goal"
          goal = budget.goal
          [{field: "amount", before: goal && money(goal.target_amount), after: money(amounts.fetch("target_amount"))},
            {field: "date", before: goal&.target_date&.iso8601, after: iso(params["target_date"]) || goal&.target_date&.iso8601}]
        when "budget.allocate"
          label = params.fetch("label")
          previous = budget.allocations.find_by(label: label)&.planned_amount
          over = budget.allocations.sum(:planned_amount) - previous.to_d + amount > budget.amount
          raise Refused, "budget_invalid" if (switch || budget.planning_method) == "zero_based" && over
          changes = [{field: label, before: previous && money(previous), after: money(amount)}]
          switch ? [{field: "method", before: budget.planning_method, after: switch}] + changes : changes
        when "budget.transfer"
          from = budget.allocations.find_by(label: params.fetch("from_label"))
          to = budget.allocations.find_by(label: params.fetch("to_label"))
          raise Refused, "budget_invalid" unless from && to && from != to && from.planned_amount >= amount
          [{field: from.label, before: money(from.planned_amount), after: money(from.planned_amount - amount)},
            {field: to.label, before: money(to.planned_amount), after: money(to.planned_amount + amount)}]
        when "budget.remove_allocation"
          row = budget.allocations.find_by(label: params.fetch("label"))
          return Outcome.new(clarifications: [clarification("label", "budget_line_unknown", options: line_options(budget))]) unless row
          [{field: row.label, before: money(row.planned_amount), after: nil}]
        when "budget.change_method"
          target = params.fetch("method")
          if %w[scheduled active].include?(budget.status) && with_method(budget, target) { budget.activation_issues(tree: category_tree).any? }
            options = (Finance::Domain::BUDGET_METHODS - [budget.planning_method]).reject { |m| with_method(budget, m) { budget.activation_issues(tree: category_tree).any? } }
            return Outcome.new(clarifications: [clarification("method", "budget_method_incomplete", options: options.map { |m| {value: m, label: m} }, value: target)])
          end
          [{field: "method", before: budget.planning_method, after: target}]
        when "budget.apply_percentage_preset"
          after = Finance::BudgetMethods::FIFTY_THIRTY_TWENTY.map { |line| "#{line[:label]} #{(BigDecimal(line[:basis_points]) / 100).to_s("F")}%" }.join(", ")
          before = budget.method_inputs.fetch("percentages", {}).map { |label, percent| "#{label} #{percent}%" }.join(", ").presence
          [{field: "percentages", before: before, after: after}]
        when "budget.set_funding_basis"
          [{field: "funding_basis", before: budget.funding_basis, after: params.fetch("basis")}]
        when "budget.record_contribution"
          [{field: "contribution", before: nil, after: "#{money(amount)} #{iso(params["date"]) || today.iso8601}"}]
        when "budget.set_components"
          parts = components(params)
          return Outcome.new(clarifications: [clarification("components", "budget_components_invalid", options: hybrid_options)]) unless parts
          [{field: "components", before: budget.components.join(", "), after: parts.join(", ")}]
        when "budget.set_limit"
          limit = budget.method_inputs["limit"]
          [{field: "limit", before: limit && "#{money(limit["amount"])} / #{limit["window"]}", after: "#{money(amount)} / #{params.fetch("window")}"}]
        when "budget.set_envelope_rollover"
          label = params.fetch("label")
          return Outcome.new(clarifications: [clarification("label", "budget_line_unknown", options: line_options(budget))]) unless budget.allocations.exists?(label: label)
          previous = envelope_rollover_state(budget, label)["rollover"]
          value = (params["direction"] == "overspent") ? -amount : amount
          [{field: label, before: previous && money(previous), after: money(value)}]
        else raise Refused, "budget_invalid"
        end
      end

      def perform(id, intent, params, category, switch)
        case intent
        when "budget.allocate"
          linked = category || ((switch == "category" && category_tree.include?(params["label"].to_s.strip)) ? params["label"].to_s.strip : nil)
          actions.allocate(id, label: params["label"], amount: params["amount"], category: linked, kind: params["kind"])
        when "budget.transfer" then actions.transfer(id, from_label: params["from_label"], to_label: params["to_label"], amount: params["amount"])
        when "budget.set_goal"
          budget = user.finance_budgets.find(id)
          actions.set_goal(id, target_amount: params["target_amount"], target_date: iso(params["target_date"]) || budget.goal&.target_date&.iso8601,
            frequency: budget.goal&.frequency)
        when "budget.remove_allocation" then actions.remove_allocation(id, label: params["label"])
        when "budget.change_method" then actions.change_method(id, method: params["method"])
        when "budget.apply_percentage_preset" then actions.apply_percentage_preset(id)
        when "budget.set_funding_basis" then actions.set_funding_basis(id, basis: params["basis"])
        when "budget.record_contribution" then actions.record_contribution(id, amount: params["amount"], on: iso(params["date"]))
        when "budget.set_components" then actions.set_components(id, components: components(params))
        when "budget.set_limit" then actions.set_limit(id, amount: params["amount"], window: params["window"])
        when "budget.set_envelope_rollover"
          amount = (params["direction"] == "overspent") ? "-#{params["amount"]}" : params["amount"]
          actions.set_envelope_rollover(id, label: params["label"], amount: amount)
        else raise Refused, "budget_invalid"
        end
      end

      # What undo needs to restore, read before the change.
      def undo_state(intent, params, budget)
        case intent
        when "budget.allocate"
          row = budget.allocations.find_by(label: params["label"])
          row && {"amount" => money(row.planned_amount), "category" => row.category, "kind" => row.kind}
        when "budget.remove_allocation"
          row = budget.allocations.find_by(label: params["label"])
          row && {"amount" => money(row.planned_amount), "category" => row.category, "kind" => row.kind}.merge(envelope_rollover_state(budget, row.label))
        when "budget.change_method" then {"method" => budget.planning_method}
        when "budget.apply_percentage_preset"
          {"percentages" => budget.method_inputs.fetch("percentages", {}), "meta" => budget.method_inputs.fetch("percentage_meta", {})}
        when "budget.set_funding_basis" then {"basis" => budget.funding_basis}
        when "budget.set_components" then {"components" => budget.components}
        when "budget.set_envelope_rollover" then envelope_rollover_state(budget, params["label"])
        end
      end

      def undo_payload(intent, budget, before, switch, params)
        payload = {"budget_id" => budget.id, "intent" => intent, "version" => version_of(budget), "before" => before, "label" => params["label"]}.compact
        if %w[budget.allocate budget.transfer budget.set_goal].include?(intent) && !switch
          payload["revision_id"] = budget.revisions.first.id
        end
        payload["switch"] = switch if switch
        payload
      end

      # Each undo is itself a BudgetActions write (audited, method-validated).
      def revert(budget, payload)
        id, before, intent = budget.id, payload["before"], payload["intent"]
        return actions.undo_command(id, payload["revision_id"]).ok if payload["revision_id"]
        case intent
        when "budget.allocate" # with a method switch: back to simple first, then the line as it was
          label = payload["label"]
          return false unless payload["switch"] && actions.change_method(id, method: "simple").ok
          before ? actions.allocate(id, label: label, amount: before["amount"], category: before["category"], kind: before["kind"]).ok : actions.remove_allocation(id, label: label).ok
        when "budget.remove_allocation"
          return false unless before
          label = payload["label"]
          ok = actions.allocate(id, label: label, amount: before["amount"], category: before["category"], kind: before["kind"]).ok
          if before["rollover"] && before["rollover_period"] == envelope_period(budget).iso8601
            ok &&= actions.set_envelope_rollover(id, label: label, amount: before["rollover"]).ok
          end
          ok
        when "budget.change_method" then actions.change_method(id, method: before["method"]).ok
        when "budget.apply_percentage_preset"
          current = budget.method_inputs.fetch("percentages", {}).keys
          ok = current.all? { |label| actions.percentage(id, label: label, percent: "0").ok }
          ok && before["percentages"].all? do |label, percent|
            meta = before["meta"].fetch(label, {})
            actions.percentage(id, label: label, percent: percent, group: meta["group"], category: meta["category"]).ok
          end
        when "budget.set_funding_basis" then actions.set_funding_basis(id, basis: before["basis"]).ok
        when "budget.set_components" then Array(before["components"]).any? && actions.set_components(id, components: before["components"]).ok
        when "budget.set_envelope_rollover"
          return false unless before&.dig("rollover_period") == envelope_period(budget).iso8601
          actions.set_envelope_rollover(id, label: payload["label"], amount: before["rollover"] || "0").ok
        else false
        end
      end

      def components(params)
        parts = params["components"].to_s.downcase.split(/[\s,+]+/).reject(&:empty?).uniq
        return nil if parts.empty? || Finance::BudgetMethods.errors?(Finance::BudgetMethods.validate_hybrid_components(parts))
        parts
      end

      def iso(value) = value.respond_to?(:iso8601) ? value.iso8601 : value.to_s.presence

      def hybrid_options = Finance::BudgetMethods::HYBRID_COMPONENTS.map { |c| {value: c, label: c} }

      # Evaluates the block as if the budget used `method` (in memory only; the attribute is restored, nothing saved).
      def with_method(budget, method)
        original = budget[:method]
        budget[:method] = method
        yield
      ensure
        budget[:method] = original
        budget.clear_attribute_changes([:method])
      end

      def category_tree = @category_tree ||= Finance::CategoryTree.new(user)

      def budget_label(budget) = budget.name.presence || budget.scope_label || I18n.t("billie_command.cards.all_spending")

      def budget_options(budgets)
        Array(budgets).sort_by(&:id).map { |b| {value: b.id.to_s, label: "#{budget_label(b)} (#{b.period})"} }
      end

      def line_options(budget) = budget.allocations.map { |row| {value: row.label, label: row.label} }
    end
  end
end
