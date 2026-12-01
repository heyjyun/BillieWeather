module BillieCommand
  module Handlers
    # account.update_balance → "accounts.update_balance" (records the balance the person sees as of a date).
    class AccountUpdateBalance < LegacyWrite
      def self.legacy_action = "accounts.update_balance"

      private

      def legacy_args(step)
        account = account_arg(step)
        return {} unless account
        {"account" => account.id.to_s, "balance" => money_value(step.params["balance"], account.currency), "date" => step.params["date"]&.iso8601}.compact
      end

      def card(_args, prepared) = generic_card("account", prepared, url: url(:finance_accounts))
    end
  end
end
