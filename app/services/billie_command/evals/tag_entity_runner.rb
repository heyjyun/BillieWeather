module BillieCommand
  module Evals
    # Run the real tag.apply validator and preview against test-owned synthetic books.
    module TagEntityRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/tag_entities/v1")
      Book = Data.define(:user, :context, :ids_by_ref)

      module_function

      def run(books:)
        raise ArgumentError, "synthetic test environment required" unless Rails.env.test?
        cases = EntityCorpus.validate!(ROOT.join("candidate.jsonl").each_line.lazy.map { |line| JSON.parse(line) }, expected_split: "candidate")
        specs = JSON.parse(ROOT.join("books.json").read)
        failures = ActiveRecord::Base.while_preventing_writes do
          cases.filter_map do |entry|
            raise ArgumentError, "unexpected tag case" unless entry.entity_kind == "tag" && entry.stage == "record_resolution"
            book = books.fetch(entry.book_id)
            spec = specs.fetch(entry.book_id)
            entry.id unless matches?(entry, book, spec)
          end
        end
        {version: "billie-tag-entity-eval/1", split: "candidate", cases: cases.size, correct: cases.size - failures.size, failures: failures}
      end

      def matches?(entry, book, spec)
        raw = {"intent" => "tag.apply", "parameters" => {"query" => spec.fetch("merchant"), "tag" => entry.text},
               "missing_fields" => [], "ambiguities" => []}
        step = Execution::Validator.new(user: book.user, context: book.context).step(raw)
        return false if step.issues.any?
        resolver = Execution::EntityResolver.new(book.user, book.context)
        outcome = Handlers::TagApply.new(user: book.user, context: book.context, resolver: resolver, urls: ->(name, **) { "/#{name}" }).prepare(step)
        if outcome.clarify?
          question = outcome.clarifications.sole
          return entry.expect.status == "missing" && outcome.operations.empty? &&
              question.values_at(:field, :code) == ["tag", "tag_unknown"] &&
              question.fetch(:options).pluck(:value).sort == spec.fetch("tags").values.sort
        end
        ids = outcome.data.fetch(:transaction_ids)
        entry.expect.status == "found" && !outcome.data.fetch(:create_tag) &&
          book.ids_by_ref.fetch(entry.expect.ref) == outcome.data.fetch(:tag_id).to_s &&
          ids.any? && book.user.finance_transactions.where(id: ids).count == ids.size
      end
      private_class_method :matches?
    end
  end
end
