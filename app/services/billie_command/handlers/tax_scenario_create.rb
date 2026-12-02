module BillieCommand
  module Handlers
    # tax.scenario.create: a what-if for Tax Planning (Tax::Planning.compare). The preview shows the tax now and with the
    # change, computed by the deterministic engine (or that it is not calculated); confirming saves the scenario.
    class TaxScenarioCreate < Base
      include TaxSupport

      def prepare(step, lock: false)
        scenario = Tax::Proposals.clean_scenario({"type" => step.params["scenario_type"], "amount" => step.params["amount"], "name" => step.params["name"]})
        return Outcome.new(clarifications: [clarification("amount", "missing")]) unless scenario
        assistant = tax_assistant(step)
        comparison = Tax::Planning.compare(assistant.profile, assistant.summary, scenario, today: today)
        currency = assistant.profile.currency
        rows = if comparison["tax_before"]
          [{label: I18n.t("billie.tax.assistant.lines.total_tax"), before: money_label(comparison["tax_before"], currency), after: money_label(comparison["tax_after"], currency)},
            {label: I18n.t("billie.tax.assistant.lines.after_tax_effect"), before: nil, after: money_label(comparison["after_tax_effect"], currency)}]
        else
          [{label: I18n.t("billie.tax.assistant.lines.tax_change"), before: nil, after: I18n.t("billie.tax.assistant.scenario.not_calculated")}]
        end
        label = scenario["name"] || I18n.t("billie.tax.scenarios.types.#{scenario["type"]}")
        Outcome.new(card: {type: "change", entity: "tax_scenario", label: label, changes: rows},
          operations: [{op: "create", target: {kind: "tax_scenario", id: "new", label: label}, before: {}, after: scenario}],
          versions: tax_version, data: {scenario: scenario, tax_year: tax_year_for(step)})
      end

      def execute(prepared)
        before = tax_store.load.revision
        subject_id = tax_subject_id
        tax_store.update(action: "billie_command_scenario") do |workspace|
          Tax::Proposals.add_scenario!(workspace, subject_id: subject_id, tax_year: prepared.data[:tax_year], scenario: prepared.data[:scenario])
          nil
        end
        Outcome.new(card: prepared.card.merge(saved: true, url: tax_url(:finance_tax_planning, tab: "scenarios")), undo: tax_undo_payload(before))
      rescue ArgumentError
        raise Refused, "tax_invalid"
      end

      private

      def money_label(value, currency) = [currency, Values.money(value)].compact.join(" ")
    end
  end
end
