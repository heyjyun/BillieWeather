module BillieCommand
  module Handlers
    class CategoryQuery < Base
      def run(_step)
        names = context.categories
        Outcome.new(card: {type: "list", metric: "categories", count: names.size, items: names.first(40).map { |name| {label: category_label(name)} }, url: url(:finance_categories)})
      end
    end
  end
end
