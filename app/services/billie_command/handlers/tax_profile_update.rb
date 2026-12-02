module BillieCommand
  module Handlers
    # tax.profile.update: facts the person states about their tax situation ("I'm married", "I started freelancing")
    # read by the deterministic Tax interpreter and validated against the fact catalog. The preview lists each fact
    # (now → new); confirming records them as the person's confirmation (provenance "billie_command"). Undoable.
    class TaxProfileUpdate < Base
      include TaxSupport

      def prepare(step, lock: false)
        assistant = tax_assistant(step)
        profile = assistant.profile
        changes = Tax::Language::Interpreter.new(step.params["statement"].to_s, profile: profile).call.changes
        changes = changes.filter_map do |change|
          definition = Tax::Knowledge.fact(change["key"]) or next
          change.merge("value" => Tax::Profile.coerce(definition, change["value"]))
        rescue Tax::Profile::InvalidValue
          nil
        end
        return Outcome.new(clarifications: [clarification("statement", "tax_no_facts")]) if changes.empty?
        rows = changes.map do |change|
          {label: fact_label(change["key"]), before: profile.known?(change["key"]) ? fact_display(change["key"], profile.value(change["key"])) : nil, after: fact_display(change["key"], change["value"])}
        end
        Outcome.new(card: {type: "change", entity: "tax_profile", label: I18n.t("billie.modules.names.tax_profile"), count: rows.size, changes: rows},
          operations: [{op: "update", target: {kind: "tax_profile", id: assistant.workspace.active_subject["id"], label: I18n.t("billie.modules.names.tax_profile")}, before: {}, after: {facts: changes.map { |c| c["key"] }}}],
          versions: tax_version, data: {changes: changes, tax_year: tax_year_for(step)})
      end

      def execute(prepared)
        before = tax_store.load.revision
        subject_id = tax_subject_id
        tax_store.update(action: "billie_command_profile") do |workspace|
          proposal = Tax::Proposals.create!(workspace, subject_id: subject_id, tax_year: prepared.data[:tax_year], changes: prepared.data[:changes], source: "billie_command")
          raise Refused, "tax_no_facts" unless proposal
          Tax::Proposals.apply!(workspace, proposal["id"])
        end
        Outcome.new(card: prepared.card.merge(saved: true, url: tax_url(:finance_tax_profile)), undo: tax_undo_payload(before))
      rescue Tax::Profile::ConfirmationRequired, Tax::Profile::InvalidValue
        raise Refused, "tax_invalid"
      end

      private

      def fact_label(key) = I18n.t("billie.tax.facts.#{key.to_s.tr(".", "_")}.label", default: key.to_s)

      def fact_display(key, value)
        case Tax::Knowledge.fact(key)&.fetch("type")
        when "boolean" then I18n.t(value ? "billie.tax.common.yes" : "billie.tax.common.no")
        when "enum" then I18n.t("billie.tax.values.#{value}", default: value.to_s.humanize)
        when "jurisdiction" then Tax::Knowledge.jurisdiction(value.to_s)&.fetch("name", nil) || value.to_s
        else value.to_s
        end
      end
    end
  end
end
