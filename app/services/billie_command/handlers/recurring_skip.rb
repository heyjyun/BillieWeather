module BillieCommand
  module Handlers
    # recurring.skip: advances next_on past the next due occurrence without posting it — parity with
    # the desktop client's existing "Skip" action (clients/universal/src/services/ledger.ts
    # skipOccurrence). Finance::RecurringRule has no skip method yet (web gap, tracked in
    # docs/architecture/recurring-bills-redesign.md), so this computes the advance itself via the
    # same Finance::Domain.next_occurrence Finance::RecurringPoster uses, rather than waiting on a
    # model change owned by a different part of this effort.
    class RecurringSkip < Base
      include SingleRecurringRule

      def prepare(step, lock: false)
        rule, question = find_one(step)
        return Outcome.new(clarifications: [question]) if question
        rule.lock! if lock
        next_date = rule.due_dates(today).first || rule.upcoming(1).first
        raise Refused, "nothing_to_skip" unless next_date
        after_date = Finance::Domain.next_occurrence(rule.start_on, next_date, rule.frequency, rule.interval)
        Outcome.new(card: {type: "change", entity: "recurring_rule", label: rule.name,
                           changes: [{field: "next_occurrence", before: next_date.iso8601, after: after_date.iso8601}]},
          operations: [{op: "update", target: {kind: "recurring_rule", id: rule.id.to_s, label: rule.name}, before: {next_on: rule.next_on&.iso8601}, after: {next_on: after_date.iso8601}}],
          versions: {"recurring_rule:#{rule.id}" => version_of(rule)},
          data: {rule_id: rule.id, previous_next_on: rule.next_on, new_next_on: after_date})
      end

      def execute(prepared)
        rule = user.finance_recurring_rules.find(prepared.data[:rule_id])
        before = rule.next_on
        rule.update!(next_on: prepared.data[:new_next_on])
        audit(rule, before, rule.next_on)
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_recurring_rules)),
          undo: {"rule_id" => rule.id, "next_on" => prepared.data[:previous_next_on]&.iso8601, "version" => version_of(rule)})
      end

      def undo(payload)
        rule = user.finance_recurring_rules.find_by(id: payload["rule_id"])
        raise Conflict if rule.nil? || version_of(rule) != payload["version"]
        before = rule.next_on
        rule.update!(next_on: payload["next_on"].presence && Date.iso8601(payload["next_on"]))
        audit(rule, before, rule.next_on)
        {type: "undone", count: 1}
      end

      private

      def audit(rule, before, after)
        Finance::AuditEvent.record!(user: user, action: "update", subject: rule, summary: rule.name, changes: {"before" => {"next_on" => before&.iso8601}, "after" => {"next_on" => after&.iso8601}})
      end
    end
  end
end
