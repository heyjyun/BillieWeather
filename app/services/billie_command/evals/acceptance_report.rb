module BillieCommand
  module Evals
    module AcceptanceReport
      module_function

      def run
        result = Runner.new(subject: "system1:seed").run(split: "heldout", store: false)
        metrics = result.metrics
        inventory = EntityCoverage.candidate_inventory
        {
          report_version: 1, subject: result.subject, corpus: result.corpus_version, split: result.split,
          command_cases: metrics.fetch("cases"),
          intent: accuracy(metrics.fetch("intent_correct"), metrics.fetch("intent_cases"), 98),
          first_pass: accuracy(metrics.fetch("first_pass_correct"), metrics.fetch("specified_cases"), 98),
          false_mutation_plans: metrics.fetch("false_mutations"), foreign_account_references: metrics.fetch("foreign_accounts"),
          candidate_entity_inventory: inventory.slice(:distinct_cases, :case_target, :remaining_cases, :distinct_lineage),
          heldout_entity_accuracy: accuracy(0, 0, 99), release_approved: false
        }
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
