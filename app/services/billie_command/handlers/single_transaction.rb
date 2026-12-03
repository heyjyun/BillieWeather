module BillieCommand
  module Handlers
    # One existing transaction, identified by text + date/period (+ amount for deletes). More than one
    # candidate → the person chooses; none → clarification. Never acts on a guess.
    module SingleTransaction
      private

      def find_one(step)
        params = step.params
        if params["transaction_id"].present?
          id = params["transaction_id"].to_s
          entry = Finance::Transaction.live.where(user_id: user.id).find_by(id: id) if id.match?(/\A\d{1,18}\z/)
          return entry ? [entry, nil] : [nil, clarification("transaction_id", "transaction_not_found")]
        end
        from, to = if params["date"] then [params["date"], params["date"]]
        elsif params["period"] then params["period"].first(2)
        else [today - 30, today]
        end
        candidates = resolver.transactions(query: params["query"], from: from, to: to, amount: params["amount"], limit: 20).to_a
        return [candidates.first, nil] if candidates.one?
        code = candidates.empty? ? "transaction_not_found" : "transaction_ambiguous"
        [nil, clarification("transaction_id", code, options: candidates.map { |entry| resolver.transaction_option(entry) })]
      end
    end
  end
end
