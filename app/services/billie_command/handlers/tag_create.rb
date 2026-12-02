module BillieCommand
  module Handlers
    # tag.create → a new Finance::Tag (shared between transactions and accounts, spec §10). There is
    # no legacy Finance::SmartCommand write action for tags (only categories/transactions), so this
    # handler talks to Finance::Tag directly instead of going through LegacyWrite.
    class TagCreate < Base
      def prepare(step, lock: false)
        name = step.params["name"].to_s.squish
        return Outcome.new(clarifications: [clarification("name", "missing")]) if name.blank?
        raise Refused, "tag_exists" if existing_tag(name)
        Outcome.new(card: card(name), operations: [{op: "create", target: {kind: "tag", id: name, label: name}}],
          versions: {"tag_name" => name.downcase}, data: {name: name})
      end

      def execute(prepared)
        tag = Finance::Tag.create!(user: user, name: prepared.data[:name])
        Outcome.new(card: prepared.card.merge(saved: true), undo: {"id" => tag.id, "name" => tag.name})
      rescue ActiveRecord::RecordInvalid
        raise Refused, "tag_exists"
      end

      def undo(payload)
        tag = Finance::Tag.where(user_id: user.id).find_by(id: payload["id"])
        raise Conflict unless tag && tag.name == payload["name"]
        # Scoped to the transaction tagging this command creates (account tagging is a different,
        # unrelated feature); TransactionTag alone decides whether the tag this command made is unused.
        raise Conflict if Finance::TransactionTag.where(tag_id: tag.id).exists?
        tag.destroy!
        {type: "undone", count: 1}
      end

      private

      def existing_tag(name) = Finance::Tag.where(user_id: user.id).where("lower(name) = ?", name.downcase).first

      def card(name) = {type: "change", entity: "tag", changes: [{field: "created", before: nil, after: name}], url: url(:finance_dimension_index, list: "tags")}
    end
  end
end
