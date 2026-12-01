module BillieCommand
  module Handlers
    # category.rename → "categories.rename" (renames everywhere it is used; exact undo).
    class CategoryRename < LegacyWrite
      def self.legacy_action = "categories.rename"

      private

      def legacy_args(step)
        from = resolver.category(step.params["from"])
        @questions << clarification("from", "category_unknown", options: resolver.category_options) unless from
        {"from" => from, "to" => step.params["to"]}.compact
      end

      def card(args, prepared) = generic_card("category", prepared, url: url(:finance_categories))
    end
  end
end
