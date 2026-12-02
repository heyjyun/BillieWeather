module BillieCommand
  module Handlers
    # tax.transactions.review: confirms the suggested tax treatment of this year's transactions that still need a tax
    # review (Tax::TransactionMapping; categories are untouched). The preview lists each transaction with its
    # suggested treatment; transactions are looked up among the person's own live records only. Undoable.
    class TaxTransactionsReview < Base
      include TaxSupport

      def prepare(step, lock: false)
        assistant = tax_assistant(step)
        learned = Tax::TransactionMapping.learned_rules(assistant.workspace)
        rows = assistant.summary.rows.select do |_entry, mapping|
          %w[suggested needs_review].include?(mapping["review_status"]) && Tax::TransactionMapping.treatment(mapping["tax_class"]) != "excluded"
        end.first(Tax::Proposals::MAX_REVIEW_ITEMS)
        raise Refused, "tax_nothing_to_review" if rows.empty?
        items = rows.map { |entry, mapping| {"transaction_id" => entry.id, "tax_class" => mapping["tax_class"] || Tax::TransactionMapping.suggest(entry, learned: learned).first} }
        changes = rows.zip(items).map do |(entry, mapping), item|
          {label: [entry.booked_on.iso8601, entry.description.to_s.first(40)].join(" · "),
           before: (mapping["review_status"] == "needs_review") ? I18n.t("billie.tax.status.needs_review", default: "needs review") : nil,
           after: I18n.t("billie.tax.classes.#{item["tax_class"]}", default: item["tax_class"])}
        end
        Outcome.new(card: {type: "change", entity: "tax_mapping", label: I18n.t("billie.tax.assistant.proposal_title.transaction_review"), count: changes.size, changes: changes},
          operations: items.map { |item| {op: "update", target: {kind: "tax_mapping", id: item["transaction_id"].to_s}, before: {}, after: {tax_class: item["tax_class"]}} },
          versions: tax_version, data: {items: items})
      end

      def execute(prepared)
        before = tax_store.load.revision
        subject_id = tax_subject_id
        entries = user.finance_transactions.live.where(id: prepared.data[:items].map { |item| item["transaction_id"] }).index_by(&:id)
        tax_store.update(action: "billie_command_review") do |workspace|
          prepared.data[:items].each do |item|
            entry = entries[item["transaction_id"]] or next
            Tax::TransactionMapping.confirm!(workspace, entry, tax_class: item["tax_class"], subject_id: subject_id, tax_year: entry.booked_on.year)
          end
          workspace.audit!("billie_command_review", {"count" => entries.size})
          nil
        end
        Outcome.new(card: prepared.card.merge(saved: true, url: tax_url(:finance_tax_preparation)), undo: tax_undo_payload(before))
      end
    end
  end
end
