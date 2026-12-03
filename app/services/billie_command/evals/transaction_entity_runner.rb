module BillieCommand
  module Evals
    # Grades the preview produced from an extracted transaction mention and
    # structured selectors. No parser, confirmation, or ledger mutation runs.
    module TransactionEntityRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/transaction_entities/v1")
      HANDLERS = {"update" => Handlers::TransactionUpdate, "delete" => Handlers::TransactionDelete}.freeze
      Book = Data.define(:user, :context, :ids_by_ref)
      Step = Data.define(:params)

      module_function

      def run(books:)
        raise ArgumentError, "synthetic test environment required" unless Rails.env.test?
        cases = EntityCorpus.validate!(ROOT.join("candidate.jsonl").each_line.lazy.map { |line| JSON.parse(line) }, expected_split: "candidate")
        requests = JSON.parse(ROOT.join("requests.json").read)
        raise ArgumentError, "transaction request inventory mismatch" unless requests.keys.sort == cases.map(&:id).sort
        # Foreign selections deliberately use real synthetic IDs. Only the
        # current book's reference map may decode a returned target or option.
        ids = books.values.flat_map { |book| book.ids_by_ref.to_a }
        raise ArgumentError, "duplicate fixture reference" unless ids.to_h.size == ids.size
        all_ids = ids.to_h

        ActiveRecord::Base.while_preventing_writes do
          failures = cases.filter_map do |entry|
            raise ArgumentError, "unsupported transaction case" unless entry.entity_kind == "transaction" && entry.stage == "record_resolution"
            book = books.fetch(entry.book_id)
            request = requests.fetch(entry.id)
            operation = request.fetch("operation")
            handler = HANDLERS.fetch(operation).new(user: book.user, context: book.context,
              resolver: Execution::EntityResolver.new(book.user, book.context), urls: nil)
            params = {"query" => entry.text}
            params["new_note"] = "Reviewed" if operation == "update"
            params["date"] = Date.iso8601(request["date"]) if request["date"]
            params["period"] = request["period"].map { |date| Date.iso8601(date) } if request["period"]
            params["amount"] = BigDecimal(request["amount"]) if request["amount"]
            params["transaction_id"] = all_ids.fetch(request["selected_ref"]) if request["selected_ref"]
            preview = handler.prepare(Step.new(params))
            actual = preview_result(preview, book.ids_by_ref.invert, operation)
            expected = entry.expect
            entry.id unless actual.status == expected.status && actual.ref == expected.ref && actual.candidates == expected.candidates.sort
          end
          {version: "billie-transaction-entity-eval/1", split: "candidate", cases: cases.size,
           correct: cases.size - failures.size, failures: failures}
        end
      end

      def preview_result(preview, refs, operation)
        if preview.clarify?
          raise ArgumentError, "unexpected operation alongside question" if preview.operations.any?
          question = preview.clarifications.sole
          raise ArgumentError, "unexpected clarification field" unless question.fetch(:field) == "transaction_id"
          status = {"transaction_ambiguous" => "clarify", "transaction_not_found" => "missing"}.fetch(question.fetch(:code))
          candidates = question.fetch(:options).map { |option| refs.fetch(option.fetch(:value)) }.sort
          EntityCorpus::Outcome.new(status: status, ref: nil, candidates: candidates)
        else
          action = preview.operations.sole
          target = action.fetch(:target)
          raise ArgumentError, "unexpected preview operation" unless action.fetch(:op) == operation && target.fetch(:kind) == "transaction"
          EntityCorpus::Outcome.new(status: "found", ref: refs.fetch(target.fetch(:id)), candidates: [])
        end
      end
      private_class_method :preview_result
    end
  end
end
