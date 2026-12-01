module BillieCommand
  module Handlers
    # category.create → Finance::SmartCommand::WriteHandlers "categories.create".
    class CategoryCreate < LegacyWrite
      def self.legacy_action = "categories.create"

      private

      def legacy_args(step)
        {"name" => step.params["name"]}
      end

      def card(args, _prepared) = {type: "change", entity: "category", changes: [{field: "created", before: nil, after: args["name"]}], url: url(:finance_categories)}
    end
  end
end
