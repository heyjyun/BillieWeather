module BillieCommand
  module Handlers
    # recurring.pause / recurring.resume: one handler, two command ids — same shape as
    # BudgetSet serving both budget.create and budget.update, chosen so each command keeps its own
    # natural-language `description`/`examples` ("pause my gym membership" vs. "resume my gym
    # membership") rather than a single generic recurring.toggle.
    class RecurringPause < Base
      include SingleRecurringRule

      def prepare(step, lock: false)
        rule, question = find_one(step)
        return Outcome.new(clarifications: [question]) if question
        rule.lock! if lock
        target = step.command.id == "recurring.pause"
        raise Refused, "no_effect" if rule.paused == target
        Outcome.new(card: {type: "change", entity: "recurring_rule", label: rule.name,
                           changes: [{field: "status", before: status(rule.paused), after: status(target)}]},
          operations: [{op: "update", target: {kind: "recurring_rule", id: rule.id.to_s, label: rule.name}, before: {paused: rule.paused}, after: {paused: target}}],
          versions: {"recurring_rule:#{rule.id}" => version_of(rule)}, data: {rule_id: rule.id, paused: target})
      end

      def execute(prepared)
        rule = user.finance_recurring_rules.find(prepared.data[:rule_id])
        before = rule.paused
        rule.update!(paused: prepared.data[:paused])
        audit(rule, before, rule.paused)
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_recurring_rules)),
          undo: {"rule_id" => rule.id, "paused" => before, "version" => version_of(rule)})
      end

      def undo(payload)
        rule = user.finance_recurring_rules.find_by(id: payload["rule_id"])
        raise Conflict if rule.nil? || version_of(rule) != payload["version"]
        before = rule.paused
        rule.update!(paused: payload["paused"])
        audit(rule, before, rule.paused)
        {type: "undone", count: 1}
      end

      private

      def status(paused) = paused ? "paused" : "active"

      def audit(rule, before, after)
        Finance::AuditEvent.record!(user: user, action: "update", subject: rule, summary: rule.name, changes: {"before" => {"paused" => before}, "after" => {"paused" => after}})
      end
    end
  end
end
