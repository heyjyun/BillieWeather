module BillieCommand
  module Handlers
    # transfer.create: an internal two-leg record (Ledger#create kind "transfer"); no money moves.
    class TransferCreate < Base
      def prepare(step, lock: false)
        params = step.params
        clarifications = []
        from = resolve(params["from_account"], params["currency"], "from_account", clarifications, :transfer_from)
        to = resolve(params["to_account"], params["currency"], "to_account", clarifications, :transfer_to)
        clarifications << clarification("to_account", "same_account", options: account_options(nil, :transfer_to)) if from && to && from.id == to.id
        if from && to && from.currency != to.currency
          raise Refused, "transfer_cross_currency"
        end
        if from && params["currency"] && from.currency && from.currency != params["currency"]
          clarifications << clarification("from_account", "currency_mismatch", options: account_options(params["currency"], :transfer_from), value: params["currency"])
        end
        return Outcome.new(clarifications: clarifications) if clarifications.any?
        # A payment into a loan is a loan repayment: it goes through financing.repayment.record (split now, principal-only
        # or pending), never as a plain transfer that would count entirely as principal (Finance::Ledger invariant).
        raise Refused, "loan_allocation_required" if to&.account_type == "loan"
        date = params["date"] || today
        card = {type: "transfer", internal: true, from: account_label(from), to: account_label(to), amount: money(params["amount"]), currency: from.currency, date: date.iso8601}
        Outcome.new(card: card, operations: [{op: "create", target: {kind: "transfer", id: "new", label: "#{card[:from]} → #{card[:to]}"}, after: card}],
          data: {draft: {"kind" => "transfer", "amount" => money(params["amount"]), "account_id" => from.id, "to_account_id" => to.id, "booked_on" => date.iso8601, "note" => params["note"]}.compact})
      end

      def execute(prepared)
        entry = ledger.create(prepared.data[:draft].symbolize_keys, actor: "user", origin: "manual")
        partner = Finance::TransactionLink.where(user_id: user.id, from_transaction_id: entry.id).pick(:to_transaction_id)
        ids = [entry.id, partner].compact
        Outcome.new(card: prepared.card.merge(saved: true, transaction_id: entry.id.to_s, url: url(:finance_transactions)),
          undo: {"entry_ids" => ids, "versions" => Finance::Transaction.where(id: ids).to_h { |e| [e.id.to_s, version_of(e)] }})
      rescue Finance::Ledger::Invalid => error
        ledger_refusal(error)
      end

      def undo(payload)
        entries = Finance::Transaction.live.where(user_id: user.id, id: payload["entry_ids"]).to_a
        raise Conflict if entries.empty? || entries.any? { |entry| payload.dig("versions", entry.id.to_s) != version_of(entry) }
        ledger.delete(entries.first, actor: "user") # deletes both legs (Ledger#group)
        {type: "undone", count: 1}
      end

      private

      def account_options(currency = nil, purpose = :any) = resolver.account_options(purpose, currency: currency)

      def resolve(reference, currency, field, clarifications, purpose)
        resolution = resolver.account(reference, currency: currency, purpose: purpose)
        return resolution.value if resolution.found?
        code = {ambiguous: "account_ambiguous", incompatible: "account_incompatible"}.fetch(resolution.status, "account_missing")
        clarifications << clarification(field, code, options: resolution.options.presence || account_options(nil, purpose))
        nil
      end
    end
  end
end
