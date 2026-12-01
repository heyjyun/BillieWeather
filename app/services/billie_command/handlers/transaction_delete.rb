module BillieCommand
  module Handlers
    class TransactionDelete < Base
      include SingleTransaction

      def prepare(step, lock: false)
        entry, question = find_one(step)
        return Outcome.new(clarifications: [question]) if question
        entry.lock! if lock
        option = resolver.transaction_option(entry)
        Outcome.new(card: {type: "change", entity: "transaction", destructive: true, label: option[:label], changes: [{field: "deleted", before: option[:label], after: nil}]},
          operations: [{op: "delete", target: {kind: "transaction", id: entry.id.to_s, label: entry.description}}],
          versions: {"transaction:#{entry.id}" => version_of(entry)}, data: {entry_id: entry.id})
      end

      def execute(prepared)
        entry = Finance::Transaction.live.where(user_id: user.id).find(prepared.data[:entry_id])
        ledger.delete(entry, actor: "user")
        Outcome.new(card: {type: "change", entity: "transaction", saved: true, destructive: true, label: entry.description, changes: [{field: "deleted", before: entry.description, after: nil}]},
          undo: {"entry_id" => entry.id})
      rescue Finance::Ledger::Invalid => error
        ledger_refusal(error)
      end

      def undo(payload)
        entry = Finance::Transaction.where(user_id: user.id).where.not(deleted_at: nil).find_by(id: payload["entry_id"])
        raise Conflict unless entry
        ledger.restore(entry, actor: "user")
        {type: "undone", count: 1}
      end
    end
  end
end
