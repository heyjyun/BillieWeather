module BillieCommand
  module Handlers
    # account.archive → "accounts.archive" (history is kept; undo un-archives).
    class AccountArchive < LegacyWrite
      def self.legacy_action = "accounts.archive"

      private

      def legacy_args(step)
        account = account_arg(step)
        account ? {"account" => account.id.to_s} : {}
      end

      def card(_args, prepared) = generic_card("account", prepared, url: url(:finance_accounts))
    end
  end
end
