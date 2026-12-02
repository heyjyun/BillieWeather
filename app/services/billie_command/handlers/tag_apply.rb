module BillieCommand
  module Handlers
    # tag.apply → adds a tag to the live transactions matching a merchant/description text (and
    # optional period), through the same editable preview/confirm step every other bulk write uses
    # (see Recategorize). The tag is resolved by name; it is created only when `create_tag` is "yes",
    # i.e. the person explicitly asked for a new tag, never silently (spec in this task's brief).
    #
    # This is always a one-off edit of the transactions that match right now: unlike the transaction
    # edit form, a command does not remember merchant rules either (see
    # Finance::SmartCommand::WriteHandlers), and there is no equivalent "tag rule" storage for a
    # standing "always tag my Starbucks purchases as Study" preference. A bare preference statement
    # with no concrete matching criteria is not this command's job; see registry.rb's description.
    class TagApply < Base
      MAX_BULK = 500

      def prepare(step, lock: false)
        name = step.params["tag"].to_s.squish
        query = step.params["query"]
        tag = find_tag(name)
        if tag.nil?
          return Outcome.new(clarifications: [clarification("tag", "tag_unknown", options: tag_options)]) unless step.params["create_tag"] == "yes"
        end
        from, to, _preset = step.params["period"]
        scope = resolver.transactions(query: query, from: from, to: to, limit: MAX_BULK)
        scope = scope.lock if lock
        entries = scope.to_a
        raise Refused, "no_effect" if entries.empty?
        already_tagged = tag ? Finance::TransactionTag.where(tag_id: tag.id, transaction_id: entries.map(&:id)).pluck(:transaction_id).to_set : Set.new
        changed = entries.reject { |entry| already_tagged.include?(entry.id) }
        raise Refused, "no_effect" if changed.empty?
        operations = changed.map { |entry| {op: "tag_apply", target: {kind: "transaction", id: entry.id, label: entry_label(entry)}, before: nil, after: name} }
        versions = changed.each_with_object({}) { |entry, out| out["tx:#{entry.id}"] = version_of(entry) }
        versions["tag"] = tag ? version_of(tag) : "pending:#{name.downcase}"
        Outcome.new(card: card(name, query, changed, operations), operations: operations, versions: versions,
          data: {tag_id: tag&.id, tag_name: name, create_tag: tag.nil?, transaction_ids: changed.map(&:id)})
      end

      def execute(prepared)
        data = prepared.data
        tag = data[:tag_id] ? Finance::Tag.find(data[:tag_id]) : Finance::Tag.create!(user: user, name: data[:tag_name])
        data[:transaction_ids].each { |transaction_id| Finance::TransactionTag.find_or_create_by!(transaction_id: transaction_id, tag_id: tag.id) }
        Outcome.new(card: prepared.card.merge(saved: true), undo: {"tag_id" => tag.id, "transaction_ids" => data[:transaction_ids], "created_tag" => data[:create_tag]})
      end

      def undo(payload)
        Finance::TransactionTag.where(tag_id: payload["tag_id"], transaction_id: payload["transaction_ids"]).delete_all
        if payload["created_tag"]
          tag = Finance::Tag.where(user_id: user.id).find_by(id: payload["tag_id"])
          # Scoped to the transaction tagging this command creates (account tagging is a different,
          # unrelated feature); TransactionTag alone decides whether the tag this command made is unused.
          tag.destroy! if tag && !Finance::TransactionTag.where(tag_id: tag.id).exists?
        end
        {type: "undone", count: Array(payload["transaction_ids"]).size}
      end

      private

      def find_tag(name)
        return nil if name.blank?
        Finance::Tag.where(user_id: user.id).where("lower(name) = ?", name.downcase).first
      end

      def tag_options
        Finance::Tag.where(user_id: user.id).active.ordered.pluck(:name).map { |n| {value: n, label: n} }
      end

      def entry_label(entry) = "#{entry.booked_on.iso8601} · #{entry.description.to_s.first(60)}"

      def card(name, query, changed, operations)
        {type: "change", entity: "transactions", count: changed.size, tag: name, query: query,
         changes: operations.first(20).map { |op| {field: "tag", label: op.dig(:target, :label), before: nil, after: name} },
         url: url(:finance_transactions, search: query)}
      end
    end
  end
end
