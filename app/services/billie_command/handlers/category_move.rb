module BillieCommand
  module Handlers
    # category.move → Finance::Category#move_to! (reparents a category, and its subtree follows; the
    # subtree's kind follows the new parent, exactly like Finance::CategoriesController#move). There
    # is no legacy Finance::SmartCommand write action for this (only create/rename), so this handler
    # calls the model directly instead of going through LegacyWrite.
    class CategoryMove < Base
      def prepare(step, lock: false)
        name = resolver.category(step.params["category"])
        return Outcome.new(clarifications: [clarification("category", "category_unknown", options: resolver.category_options)]) unless name
        category = find_category(name, lock)
        return Outcome.new(clarifications: [clarification("category", "category_unknown", options: resolver.category_options)]) unless category

        parent_input = step.params["new_parent"]
        parent = nil
        if parent_input.present?
          parent_name = resolver.category(parent_input)
          return Outcome.new(clarifications: [clarification("new_parent", "category_unknown", options: resolver.category_options)]) unless parent_name
          parent = find_category(parent_name, lock)
          return Outcome.new(clarifications: [clarification("new_parent", "category_unknown", options: resolver.category_options)]) unless parent
        end
        raise Refused, "no_effect" if parent&.id == category.parent_id || (parent.nil? && category.parent_id.nil?)
        raise Refused, "protected" if parent && category.transfers_root?
        raise Refused, "category_cycle" if parent && (parent.id == category.id || category.descendant_ids.include?(parent.id))

        Outcome.new(card: card(category, parent), operations: [{op: "move", target: {kind: "category", id: category.id, label: category.name},
                                                                before: category.parent&.name, after: parent&.name}],
          versions: {"category" => version_of(category)}, data: {category_id: category.id, parent_id: parent&.id})
      end

      def execute(prepared)
        category = Finance::Category.where(user_id: user.id).find(prepared.data[:category_id])
        before_parent_id = category.parent_id
        parent = prepared.data[:parent_id] && Finance::Category.where(user_id: user.id).find(prepared.data[:parent_id])
        category.move_to!(parent)
        Outcome.new(card: prepared.card.merge(saved: true), undo: {"category_id" => category.id, "from_parent_id" => before_parent_id})
      rescue Finance::Category::Invalid => error
        raise Refused, error.code.to_s.presence || "invalid_entry"
      end

      def undo(payload)
        category = Finance::Category.where(user_id: user.id).lock.find_by(id: payload["category_id"])
        raise Conflict unless category
        from_parent = payload["from_parent_id"] && Finance::Category.where(user_id: user.id).find_by(id: payload["from_parent_id"])
        raise Conflict if payload["from_parent_id"] && from_parent.nil?
        category.move_to!(from_parent)
        {type: "undone", count: 1}
      rescue Finance::Category::Invalid
        raise Conflict
      end

      private

      def find_category(name, lock)
        scope = Finance::Category.for_user(user)
        scope = scope.lock if lock
        scope.where("lower(name) = lower(?)", name).first
      end

      def card(category, parent)
        {type: "change", entity: "category", changes: [{field: "parent", before: category.parent&.name, after: parent&.name}], url: url(:finance_categories)}
      end
    end
  end
end
