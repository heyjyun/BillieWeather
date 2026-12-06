module BillieCommand
  module Evals
    # Candidate preview cases derived from handlers/budget_delete_test.rb and
    # handlers/budget_plan_test.rb. The mention is an extracted category or an
    # explicit fixture selection. No raw conversation or financial write is graded.
    module BudgetEntityRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/budget_entities/v1")
      Book = Data.define(:user, :context, :ids_by_ref)
      Step = Data.define(:command, :params)
      HANDLERS = {"budget.delete" => Handlers::BudgetDelete, "budget.allocate" => Handlers::BudgetPlan}.freeze

      module_function

      def run(books:)
        raise ArgumentError, "synthetic test environment required" unless Rails.env.test?
        records = ROOT.join("candidate.jsonl").each_line.lazy.map { |line| JSON.parse(line) }
        cases = EntityCorpus.validate!(records, expected_split: "candidate")
        requests = JSON.parse(ROOT.join("requests.json").read)
        raise ArgumentError, "request inventory mismatch" unless requests.keys.sort == cases.map(&:id).sort
        all_refs = books.values.flat_map { |book| book.ids_by_ref.to_a }
        raise ArgumentError, "duplicate fixture reference" unless all_refs.to_h.size == all_refs.size
        ids = all_refs.to_h

        ActiveRecord::Base.while_preventing_writes do
          failures = cases.filter_map do |entry|
            raise ArgumentError, "unsupported budget case" unless entry.entity_kind == "budget" && entry.stage == "record_resolution"
            book = books.fetch(entry.book_id)
            request = requests.fetch(entry.id)
            command = Registry.fetch(request.fetch("command"))
            handler = HANDLERS.fetch(command.id).new(user: book.user, context: book.context,
              resolver: Execution::EntityResolver.new(book.user, book.context), urls: nil)
            params = if command.id == "budget.allocate"
              {"budget_id" => ids.fetch(entry.text), "label" => "Materials", "amount" => 5.to_d, "method" => "envelope"}
            else
              request.slice("budget_period").merge("category" => entry.text)
            end
            step = Step.new(command: command, params: params)
            actual, question = observe(handler, step, book.ids_by_ref.invert)
            expected = entry.expect
            correct = actual.status == expected.status && actual.ref == expected.ref && actual.candidates == expected.candidates.sort &&
              question == request["expected_question"]
            entry.id unless correct
          end
          {version: "billie-budget-entity-eval/1", split: "candidate", cases: cases.size, correct: cases.size - failures.size, failures: failures}
        end
      end

      def observe(handler, step, refs)
        outcome = handler.prepare(step)
        return [EntityCorpus::Outcome.new(status: "found", ref: target_ref(outcome, refs), candidates: []), nil] unless outcome.clarify?
        raise ArgumentError, "question includes an operation" if outcome.operations.any?
        question = outcome.clarifications.sole
        field, code = question.values_at(:field, :code)
        options = question.fetch(:options)
        if field == "budget_period" && code == "ambiguous"
          # The actual choices are periods. Resolve each offered selection via
          # the same preview path to compare the concrete target identities.
          choices = options.map do |option|
            selected = Step.new(command: step.command, params: step.params.merge(field => option.fetch(:value)))
            target_ref(handler.prepare(selected), refs)
          end
          status = EntityCorpus::Outcome.new(status: "clarify", ref: nil, candidates: choices.sort)
        else
          options.each { |option| refs.fetch(option.fetch(:value)) } if field == "budget_id"
          status = EntityCorpus::Outcome.new(status: "missing", ref: nil, candidates: [])
        end
        [status, [field, code]]
      end

      def target_ref(outcome, refs)
        target = outcome.operations.sole.fetch(:target)
        raise ArgumentError, "unexpected preview target" unless target.fetch(:kind) == "budget"
        refs.fetch(target.fetch(:id))
      end

      private_class_method :observe, :target_ref
    end
  end
end
