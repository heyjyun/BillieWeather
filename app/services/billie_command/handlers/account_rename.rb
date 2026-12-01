module BillieCommand
  module Handlers
    class AccountRename < LegacyWrite
      def self.legacy_action = "accounts.rename"

      private

      def legacy_args(step)
        account = account_arg(step)
        account ? {"account" => account.id.to_s, "name" => step.params["name"]} : {}
      end

      def card(_args, prepared) = generic_card("account", prepared, url: url(:finance_accounts))
    end
  end
end
