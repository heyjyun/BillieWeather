module BillieCommand
  module Handlers
    # transaction.query: the matching rows (newest first, at most 8 shown) and a link to the same
    # filter on the Transactions page.
    class TransactionQuery < Base
      def run(step)
        params = step.params
        from, to, preset = params["period"] || [nil, today, "all_time"]
        if params["category"].present?
          resolution = resolver.category_resolution(params["category"])
          unless resolution.found?
            options = resolution.options.presence || resolver.category_options
            return Outcome.new(clarifications: [clarification("category", "category_unknown", options: options)])
          end
          category = resolution.value
        end
        scope = resolver.transactions(query: params["query"], from: from, to: to, limit: nil)
        scope = scope.where(category: Finance::CategoryTree.new(user).subtree(category).presence || [category]) if category
        scope = scope.where("ABS(finance_transactions.amount) >= ?", params["min_amount"]) if params["min_amount"]
        count = scope.count
        items = scope.limit(8).map do |entry|
          {label: entry.description.to_s.first(60), sub: "#{entry.booked_on.iso8601} · #{category_label(entry.category)}", amount: money(entry.amount), currency: entry.denominated_currency}
        end
        Outcome.new(card: {type: "list", metric: "transactions", count: count, period: period_card([from, to, preset]), items: items,
                           url: url(:finance_transactions, search: params["query"], category: category, start_date: from&.iso8601, end_date: (to.iso8601 if from))}.compact)
      end
    end
  end
end
