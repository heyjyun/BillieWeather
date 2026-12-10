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
        due = rule.due_dates(today)
        raise Refused, "nothing_due" if due.empty?
        # RecurringPoster can post earlier dates and stop at a pending smart_match date without advancing next_on, so
        # the first due date may already be posted: target the first one with no linked transaction row of any status (same scope as the guard and the unique index).
        date = due.find { |on| !Finance::Transaction.where(user_id: user.id, recurring_rule_id: rule.id, recurring_on: on).exists? }
        raise Refused, "already_posted" unless date
        raise Refused, "already_posted" if Finance::Transaction.where(user_id: user.id, recurring_rule_id: rule.id, recurring_on: date).exists?
        amount = (rule.template.is_a?(Hash) && rule.template["amount"]) ? money(BigDecimal(rule.template["amount"].to_s)) : nil
        verb = (rule.template.is_a?(Hash) && rule.template["kind"] == "income") ? "received" : "paid"
        changes = [{field: verb, before: nil, after: {date: date.iso8601, amount: amount}}]
        match = Finance::RecurringMatcher.new(user).evaluate(rule, date) if rule.recording_method == "smart_match"
        raise Refused, "match_review_required" if match&.outcome == :pending
        existing = match&.link_transaction
        if existing
          changes << {field: "matched_transaction_id", before: nil, after: existing.id}
        elsif loans.loan_rule?(rule)
          # A loan payment is shown (and posted) with the Financing Engine's allocation; unknown interest is refused.
          split = loans.scheduled_split(rule, date)
          if split.ok?
            parts = split.value
            changes += %i[principal interest fees escrow].filter_map do |part|
              value = parts.public_send(part)
              {field: part.to_s, before: nil, after: money(value)} if value.positive? || part == :interest
            end
          else
            # Recorded as a pending repayment: cash leaves the paying account, the loan is reduced only once allocated.
            changes << {field: "allocation", before: nil, after: "pending"}
          end
        end
        Outcome.new(card: {type: "change", entity: "recurring_rule", label: rule.name, changes: changes},
          operations: [{op: existing ? "update" : "create", target: {kind: "transaction", id: existing&.id&.to_s || "new", label: rule.name}, after: {recurring_rule_id: rule.id, recurring_on: date.iso8601}}],
          versions: {"recurring_rule:#{rule.id}" => version_of(rule)}, data: {rule_id: rule.id, date: date})
      end

      def execute(prepared)
        rule = user.finance_recurring_rules.find(prepared.data[:rule_id])
        date = prepared.data[:date]
        amount = (rule.template.is_a?(Hash) && rule.template["amount"]) ? money(BigDecimal(rule.template["amount"].to_s)) : nil
        result = Finance::RecurringPoster.call(user: user, today: today, rules: [rule], only_on: date)
        raise Refused, result[:failed].first.last.first if result[:failed].any?
        raise Refused, "already_posted" if result[:posted].zero?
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

      def loans = (@loans ||= Finance::Financing::LoanPayments.new(user, today: today))

      def audit(rule, date, amount)
        Finance::AuditEvent.record!(user: user, action: "create", subject: rule, summary: rule.name, changes: {"before" => {}, "after" => {"recurring_on" => date.iso8601, "amount" => amount}})
      end
    end
  end
end
