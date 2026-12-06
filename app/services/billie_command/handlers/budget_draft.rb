module BillieCommand
  module Handlers
    # budget.draft_activate / budget.draft_discard: act on ONE saved budget draft through Finance::BudgetDrafts
    # (§9.4 "Save the draft" / "Confirm and activate", §12 Draft → Active).
    #
    #   "which draft?"  the drafts come from BudgetDrafts#drafts; a draft is chosen by id (from a clarification) or
    #                   by its name; the only draft is taken when nothing else identifies one.
    #   prepare         BudgetDrafts#load(id) gives the method-aware impact preview and whether the plan can be
    #                   activated (a zero-based plan must be balanced); nothing is written.
    #   execute         BudgetDrafts#activate(id, expected_version:, confirmed: true) or #discard(id, expected_version:),
    #                   bound to the version the person saw, after the person confirmed (high risk, explicit).
    #   undo            discard is undone by saving the same plan as a draft again (BudgetDrafts#propose + #confirm,
    #                   activate: false); activation has no undo (an active budget never returns to draft).
    class BudgetDraft < Base
      ACTIVATE = "budget.draft_activate".freeze

      def prepare(step, lock: false)
        drafts = Finance::BudgetDrafts.new(user)
        listed = drafts.drafts
        chosen = choose(listed, step.params)
        return Outcome.new(clarifications: [chosen]) if chosen.key?(:code)
        scope = user.finance_budgets
        budget = (lock ? scope.lock : scope).find_by(id: chosen[:id], status: "draft")
        return Outcome.new(clarifications: [clarification("draft_id", "budget_draft_not_found", options: options(listed))]) unless budget

        loaded = drafts.load(budget.id)
        activate = step.command.id == ACTIVATE
        if activate && !(loaded.ok && loaded.activatable)
          blockers = Array(loaded.warnings) + Array(loaded.errors)
          raise Refused, (blockers.any? { |w| w[:code] == "not_fully_allocated" }) ? "budget_not_balanced" : "budget_not_activatable"
        end
        label = label_of(budget)
        version = drafts.version_of(budget)
        after = activate ? "active" : nil
        card = {type: "change", entity: "budget", label: label, period: budget.period, currency: budget.planning_currency,
                changes: [{field: "status", before: "draft", after: after}, {field: "amount", before: money(budget.amount), after: activate ? money(budget.amount) : nil}],
                plan: loaded.ok ? {method: budget.planning_method, preview: loaded.preview, warnings: loaded.warnings} : {method: budget.planning_method}}
        Outcome.new(card: card,
          operations: [{op: activate ? "update" : "delete", target: {kind: "budget", id: budget.id.to_s, label: label}, before: {status: "draft"},
                        after: activate ? {status: "active"} : nil}],
          versions: {"budget:#{budget.id}" => version},
          data: {id: budget.id, version: version, activate: activate, plan: loaded.ok ? loaded.plan : nil})
      end

      def execute(prepared)
        data = prepared.data
        drafts = Finance::BudgetDrafts.new(user)
        result = if data[:activate]
          drafts.activate(data[:id], expected_version: data[:version], confirmed: true)
        else
          drafts.discard(data[:id], expected_version: data[:version])
        end
        unless result.ok
          raise Refused, case result.code
          when "not_activatable" then "budget_not_activatable"
          when "stale_proposal" then "stale_plan"
          else "budget_invalid"
          end
        end
        undo = (!data[:activate] && data[:plan]) ? {"plan" => data[:plan]} : nil
        Outcome.new(card: prepared.card.except(:plan).merge(saved: true, url: url(:finance_budgets)), undo: undo)
      end

      # Discard only: the same plan saved as a draft again (a new record; BudgetDrafts re-validates it, and refuses
      # when the scope was taken meanwhile).
      def undo(payload)
        drafts = Finance::BudgetDrafts.new(user)
        proposal = drafts.propose(payload["plan"])
        raise Conflict unless proposal.ok
        saved = drafts.confirm(token: proposal.token, plan: payload["plan"], idempotency_key: SecureRandom.uuid, confirmed: true, activate: false)
        raise Conflict unless saved.ok
        {type: "undone", count: 1}
      end

      private

      def choose(listed, params)
        if params["draft_id"].present?
          found = listed.find { |draft| draft[:id].to_s == params["draft_id"].to_s }
          return found || clarification("draft_id", "budget_draft_not_found", options: options(listed))
        end
        candidates = listed
        if params["name"].present?
          wanted = params["name"].to_s.strip.downcase
          candidates = listed.select { |draft| draft[:name].to_s.downcase == wanted }
          candidates = listed.select { |draft| draft[:name].to_s.downcase.include?(wanted) } if candidates.empty?
        end
        return candidates.first if candidates.size == 1
        clarification("draft_id", candidates.empty? ? "budget_draft_not_found" : "budget_draft_ambiguous", options: options(candidates.presence || listed))
      end

      def options(listed)
        listed.map { |draft| {value: draft[:id].to_s, label: "#{draft[:name].presence || I18n.t("billie_command.cards.all_spending")} (#{draft[:period]}, #{draft[:amount]} #{draft[:currency]})"} }
      end

      def label_of(budget) = budget.name.presence || budget.scope_label || I18n.t("billie_command.cards.all_spending")
    end
  end
end
