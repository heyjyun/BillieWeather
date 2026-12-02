module BillieCommand
  module Handlers
    # recurring.confirm: posts exactly the next due occurrence now ("confirm receipt" for an income
    # rule, "mark as paid" for an expense/transfer rule) — a single-date version of
    # Finance::RecurringPoster#call, reusing the same (recurring_rule_id, recurring_on, account)
    # unique index so it stays idempotent under a retry or a double-tap. No undo: unlike a manual
    # entry, the posted row may already be reconciled against an imported statement by the time
    # someone would want to undo it, so Finance::Ledger's own delete (from the Transactions page)
    # is the supported way to remove it — the Registry entry for this command should set `undo:
    # "none"`.
    class RecurringConfirm < Base
      include SingleRecurringRule

      def prepare(step, lock: false)
        rule, question = find_one(step)
        return Outcome.new(clarifications: [question]) if question
        rule.lock! if lock
        date = rule.due_dates(today).first
        raise Refused, "nothing_due" unless date
        raise Refused, "already_posted" if Finance::Transaction.where(user_id: user.id, recurring_rule_id: rule.id, recurring_on: date).exists?
        amount = (rule.template.is_a?(Hash) && rule.template["amount"]) ? money(BigDecimal(rule.template["amount"].to_s)) : nil
        verb = (rule.template.is_a?(Hash) && rule.template["kind"] == "income") ? "received" : "paid"
        Outcome.new(card: {type: "change", entity: "recurring_rule", label: rule.name, changes: [{field: verb, before: nil, after: {date: date.iso8601, amount: amount}}]},
          operations: [{op: "create", target: {kind: "transaction", id: "new", label: rule.name}, after: {recurring_rule_id: rule.id, recurring_on: date.iso8601}}],
          versions: {"recurring_rule:#{rule.id}" => version_of(rule)}, data: {rule_id: rule.id, date: date})
      end

      def execute(prepared)
        rule = user.finance_recurring_rules.find(prepared.data[:rule_id])
        date = prepared.data[:date]
        amount = (rule.template.is_a?(Hash) && rule.template["amount"]) ? money(BigDecimal(rule.template["amount"].to_s)) : nil
        ledger.create(rule.template.symbolize_keys.merge(booked_on: date.iso8601), actor: "user", origin: "recurring", recurring: [rule, date])
        last = rule.due_dates(today).last || (rule.next_on && rule.next_on - 1)
        if last
          rule.update_columns(next_on: Finance::Domain.next_occurrence(rule.start_on, last, rule.frequency, rule.interval), updated_at: Time.current)
        end
        audit(rule, date, amount)
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_recurring_rules)))
      rescue Finance::Ledger::Invalid => error
        ledger_refusal(error)
      rescue ActiveRecord::RecordNotUnique
        raise Refused, "already_posted"
      end

      # The handler contract (prepare/execute/undo) still answers undo: never offered (Registry undo "none", so no undo
      # payload is stored), and refused if ever reached.
      def undo(_payload)
        raise Refused, "undo_unavailable"
      end

      private

      def audit(rule, date, amount)
        Finance::AuditEvent.record!(user: user, action: "create", subject: rule, summary: rule.name, changes: {"before" => {}, "after" => {"recurring_on" => date.iso8601, "amount" => amount}})
      end
    end
  end
end
