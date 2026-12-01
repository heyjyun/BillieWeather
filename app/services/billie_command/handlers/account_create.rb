module BillieCommand
  module Handlers
    # account.create → Finance::SmartCommand::AccountHandlers "accounts.create" (manual account; undo
    # removes it while nothing uses it). Never created implicitly from an ambiguous name elsewhere.
    class AccountCreate < LegacyWrite
      def self.legacy_action = "accounts.create"

      private

      def legacy_args(step)
        currency = step.params["currency"] || base_currency
        {"name" => step.params["name"], "type" => step.params["account_type"] || "other", "institution" => step.params["institution"],
         "currency" => currency, "balance" => step.params["balance"] && money_value(step.params["balance"], currency)}.compact
      end

      def card(args, prepared) = generic_card("account", prepared, label: args["name"], url: url(:finance_accounts))
    end
  end
end
