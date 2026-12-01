module BillieCommand
  module Handlers
    # transaction.include → "transactions.include" (count them again).
    class TransactionInclude < LegacyWrite
      def self.legacy_action = "transactions.include"

      private

      def legacy_args(step) = {"query" => step.params["query"], "period" => legacy_period(step.params["period"])}.compact
      def card(args, prepared) = generic_card("transactions", prepared, query: args["query"], url: url(:finance_transactions, search: args["query"]))
    end
  end
end
