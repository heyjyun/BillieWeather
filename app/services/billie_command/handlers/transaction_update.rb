module BillieCommand
  module Handlers
    class TransactionUpdate < Base
      include SingleTransaction

      def prepare(step, lock: false)
        entry, question = find_one(step)
        return Outcome.new(clarifications: [question]) if question
        changes = {}
        changes[:amount] = money(step.params["new_amount"]) if step.params["new_amount"]
        changes[:booked_on] = step.params["new_date"].iso8601 if step.params["new_date"]
        changes[:note] = step.params["new_note"] if step.params["new_note"]
        if step.params["new_category"]
          category = resolver.category(step.params["new_category"])
          return Outcome.new(clarifications: [clarification("new_category", "category_unknown", options: resolver.category_options(step.params["new_category"]))]) unless category
          changes[:category] = category
        end
        return Outcome.new(clarifications: [clarification("new_amount", "nothing_to_change")]) if changes.empty?
        if !entry.manual? && (changes.keys & %i[amount booked_on]).any?
          raise Refused, "imported_entry_fields"
        end
        entry.lock! if lock
        before = {amount: money(entry.amount.abs), booked_on: entry.booked_on.iso8601, note: entry.note, category: entry.category}
        rows = changes.map { |field, value| {field: field.to_s, before: before[field], after: value} }
        Outcome.new(card: {type: "change", entity: "transaction", label: resolver.transaction_option(entry)[:label], changes: rows},
          operations: [{op: "update", target: {kind: "transaction", id: entry.id.to_s, label: entry.description}, before: before.slice(*changes.keys), after: changes}],
          versions: {"transaction:#{entry.id}" => version_of(entry)}, data: {entry_id: entry.id, changes: changes, before: before.slice(*changes.keys)})
      end

      def execute(prepared)
        entry = Finance::Transaction.live.where(user_id: user.id).find(prepared.data[:entry_id])
        changes = prepared.data[:changes]
        params = changes.transform_keys(&:to_s)
        params["amount"] = signed(entry, params["amount"]) if params["amount"]
        ledger.update(entry, params.symbolize_keys, actor: "user")
        entry.reload
        Outcome.new(card: {type: "change", entity: "transaction", saved: true, label: resolver.transaction_option(entry)[:label],
                           changes: changes.map { |field, value| {field: field.to_s, before: prepared.data[:before][field], after: value} }, url: url(:finance_transactions)},
          undo: {"entry_id" => entry.id, "before" => prepared.data[:before].transform_keys(&:to_s), "version" => version_of(entry)})
      rescue Finance::Ledger::Invalid => error
        ledger_refusal(error)
      end

      def undo(payload)
        entry = Finance::Transaction.live.where(user_id: user.id).find_by(id: payload["entry_id"])
        raise Conflict if entry.nil? || version_of(entry) != payload["version"]
        params = payload["before"].dup
        params["amount"] = signed(entry, params["amount"]) if params["amount"]
        ledger.update(entry, params.symbolize_keys, actor: "user")
        {type: "undone", count: 1}
      end

      private

      # Ledger#update takes the amount as typed (positive) for manual entries.
      def signed(_entry, amount) = amount
    end
  end
end
