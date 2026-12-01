module BillieCommand
  module Handlers
    # transaction.exclude → "transactions.exclude" (rows stay, but stop counting in totals).
    class TransactionExclude < LegacyWrite
      def self.legacy_action = "transactions.exclude"

      private

      def legacy_args(step) = {"query" => step.params["query"], "period" => legacy_period(step.params["period"])}.compact
      def card(args, prepared) = generic_card("transactions", prepared, query: args["query"], url: url(:finance_transactions, search: args["query"]))
    end
  end
end
