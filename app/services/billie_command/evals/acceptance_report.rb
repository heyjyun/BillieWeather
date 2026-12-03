module BillieCommand
  module Evals
    module AcceptanceReport
      # These gates require evidence outside the seed parser and candidate
      # inventory. This report cannot certify an execution or a release review.
      EXTERNAL_GATES = %w[ambiguous_entity_clarification unauthorized_mutations cross_tenant_financial_references
        structured_history_restoration cross_module_tool_integration learning_lifecycle client_consistency independent_security_review].freeze

      module_function

      def run
        result = Runner.new(subject: "system1:seed").run(split: "heldout", store: false)
        metrics = result.metrics
        inventory = EntityCoverage.candidate_inventory
        report = {
          report_version: 2, subject: result.subject, corpus: result.corpus_version, split: result.split,
          command_cases: metrics.fetch("cases"),
          intent: accuracy(metrics.fetch("intent_correct"), metrics.fetch("intent_cases"), 98),
          first_pass: accuracy(metrics.fetch("first_pass_correct"), metrics.fetch("specified_cases"), 98),
          false_mutation_plans: metrics.fetch("false_mutations"), foreign_account_references: metrics.fetch("foreign_accounts"),
          candidate_entity_inventory: inventory.slice(:distinct_cases, :case_target, :remaining_cases, :distinct_lineage),
          heldout_entity_accuracy: accuracy(0, 0, 99), release_approved: false
        }
        blockers = %i[intent first_pass heldout_entity_accuracy].filter_map { |name| name.to_s unless report.fetch(name)[:status] == "met" }
        blockers << "entity_case_target" unless inventory[:case_count_target_met]
        blockers << "false_mutation_plans" if report[:false_mutation_plans].positive?
        blockers << "foreign_account_references" if report[:foreign_account_references].positive?
        report.merge(unverified_external_gates: EXTERNAL_GATES, blocking_gates: blockers + EXTERNAL_GATES)
      end

      def accuracy(correct, evaluated, target)
        status = if evaluated.zero?
          "unmeasured"
        elsif correct * 100 >= target * evaluated
          "met"
        else
          "below_target"
        end
        {correct: correct, evaluated: evaluated, target_percent: target, status: status}
      end
    end
  end
end
