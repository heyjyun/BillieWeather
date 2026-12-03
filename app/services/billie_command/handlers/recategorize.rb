module BillieCommand
  module Handlers
    # transaction.recategorize → Finance::SmartCommand::WriteHandlers "transactions.categorize"
    # (bulk-limited, row-locked, exact undo; the person's own manual categories are changed only because
    # they asked for it here).
    class Recategorize < LegacyWrite
      def self.legacy_action = "transactions.categorize"

      private

      def legacy_args(step)
        category = resolver.category(step.params["category"])
        @questions << clarification("category", "category_unknown", options: resolver.category_options(step.params["category"])) unless category
        {"query" => step.params["query"], "category" => category, "period" => legacy_period(step.params["period"])}.compact
      end

      # The legacy operation's `before` is {category: name} (or a bare name); never show the hash itself.
      def before_category(before)
        before.is_a?(Hash) ? (before[:category] || before["category"]).to_s : before.to_s
      end

      def card(args, prepared)
        {type: "change", entity: "transactions", count: prepared[:operations].size, query: args["query"], category: args["category"], category_label: category_label(args["category"]),
         changes: prepared[:operations].first(20).map { |op| {field: "category", label: op.dig(:target, :label), before: category_label(before_category(op[:before])), after: category_label(args["category"])} },
         url: url(:finance_transactions, search: args["query"])}
      end
    end
  end
end
