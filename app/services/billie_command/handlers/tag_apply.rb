module BillieCommand
  module Handlers
    # tag.apply → adds a tag to the live transactions matching a merchant/description text (and
    # optional period), through the same editable preview/confirm step every other bulk write uses
    # (see Recategorize). The tag is resolved by name; it is created only when `create_tag` is "yes",
    # i.e. the person explicitly asked for a new tag, never silently (spec in this task's brief).
    #
    # One-off vs. standing rule — both explicit, never inferred:
    #   `always` absent/"no" (default, unchanged since before Finance::TagRule existed): a one-off edit
    #   of only the transactions that match right now. Unlike the transaction edit form, this never
    #   remembers a merchant rule either (see Finance::SmartCommand::WriteHandlers).
    #   `always` == "yes": the person explicitly asked for this to keep happening. In addition to the
    #   one-off tag, this also creates a persistent Finance::TagRule — but only when every matched
    #   transaction shares one merchant key (Finance::Categorizer.merchant_key of its original
    #   description): a free-text `query` can match several unrelated merchants (it is an ILIKE search
    #   across description/original_description/merchant name, not itself a merchant condition), and a
    #   rule built from an ambiguous match would apply to the wrong future transactions. When it can't
    #   be derived, the one-off tagging still happens and the preview card says so explicitly
    #   (`rule.reason`) — never silently create a broader or narrower rule than what was asked for. A
    #   bare preference statement with no concrete matching criteria is still not this command's job
    #   either way; see registry.rb's description.
    #   The preview card always reports `rule: {requested:, standing:, merchant_key:, reason:}` so the
    #   distinction is explicit to the person before they confirm, not just inferred from the words
    #   System 1 happened to pick.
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
        rule_plan = rule_plan_for(step, changed)
        Outcome.new(card: card(name, query, changed, operations, rule_plan), operations: operations, versions: versions,
          data: {tag_id: tag&.id, tag_name: name, create_tag: tag.nil?, transaction_ids: changed.map(&:id), rule_merchant_key: rule_plan&.fetch(:merchant_key, nil)})
      end

      def execute(prepared)
        data = prepared.data
        tag = data[:tag_id] ? Finance::Tag.find(data[:tag_id]) : Finance::Tag.create!(user: user, name: data[:tag_name])
        data[:transaction_ids].each { |transaction_id| Finance::TransactionTag.find_or_create_by!(transaction_id: transaction_id, tag_id: tag.id) }
        rule_id, rule_created, rule_batch_id = create_rule_if_requested(data, tag)
        Outcome.new(card: prepared.card.merge(saved: true),
          undo: {"tag_id" => tag.id, "transaction_ids" => data[:transaction_ids], "created_tag" => data[:create_tag],
                 "rule_id" => rule_id, "rule_created" => rule_created, "rule_batch_id" => rule_batch_id})
      end

      def undo(payload)
        Finance::TransactionTag.where(tag_id: payload["tag_id"], transaction_id: payload["transaction_ids"]).delete_all
        if payload["rule_batch_id"]
          begin
            ledger.undo_batch(payload["rule_batch_id"])
          rescue Finance::Ledger::Invalid
            # Already undone, or every row the rule touched has changed since — same tolerance
            # Finance::Ledger#undo_batch already has for its own callers.
          end
        end
        if payload["rule_id"] && payload["rule_created"]
          Finance::TagRule.where(user_id: user.id).find_by(id: payload["rule_id"])&.destroy
        end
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

      # What "always" would do, computed in #prepare so the preview card can say so before anything is
      # saved. nil when `always` was not requested at all (the card still reports `requested: false`).
      def rule_plan_for(step, changed)
        return nil unless step.params["always"] == "yes"
        keys = changed.filter_map(&:merchant_key).uniq
        if keys.size == 1
          {merchant_key: keys.first, reason: nil}
        else
          {merchant_key: nil, reason: "ambiguous_merchant"}
        end
      end

      # Creates (or reuses) the Finance::TagRule "always" asked for, and sweeps every other currently
      # matching transaction into the same audited batch Finance::TagRuleApplier always uses — not just
      # the ones this one-off command happened to match (e.g. outside its `period`). Returns
      # [rule_id, rule_created?, rule_batch_id_or_nil].
      def create_rule_if_requested(data, tag)
        merchant_key = data[:rule_merchant_key]
        return [nil, false, nil] unless merchant_key
        existing = Finance::TagRule.find_by(user_id: user.id, tag_id: tag.id, merchant_key: merchant_key, category: nil, bank_account_id: nil, project_id: nil)
        rule = existing || Finance::TagRule.create!(user: user, tag: tag, merchant_key: merchant_key)
        result = Finance::TagRuleApplier.apply!(user: user, rules: [rule])
        [rule.id, existing.nil?, result[:batch_id]]
      end

      def card(name, query, changed, operations, rule_plan)
        {type: "change", entity: "transactions", count: changed.size, tag: name, query: query,
         changes: operations.first(20).map { |op| {field: "tag", label: op.dig(:target, :label), before: nil, after: name} },
         url: url(:finance_transactions, search: query),
         rule: {requested: rule_plan.present?, standing: rule_plan&.fetch(:merchant_key, nil).present?,
                merchant_key: rule_plan&.fetch(:merchant_key, nil), reason: rule_plan&.fetch(:reason, nil)}}
      end
    end
  end
end
