module BillieCommand
  module Evals
    # Reads a test-owned synthetic directory with the production name/merchant
    # lookups. It never prepares or executes a financial change. Cases begin at
    # the record mention; neither the language parser nor a provider is graded.
    module DomainEntityRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/entity_domains/v1")
      Book = Data.define(:user, :references)
      Step = Data.define(:params)
      Context = Data.define(:today)

      class Lookup < Handlers::Base
        include Handlers::FixedAssetSupport
        include Handlers::SingleRecurringRule

        def resolve(kind, text)
          case kind
          when "fixed_asset"
            record, outcome = asset_for(Step.new({"asset" => text}))
            [record, outcome&.clarifications&.first]
          when "recurring_rule"
            find_one(Step.new({"rule" => text}))
          else
            raise ArgumentError, "unsupported entity kind"
          end
        end
      end

      module_function

      def run(books:)
        raise ArgumentError, "synthetic test environment required" unless Rails.env.test?
        rows = ROOT.join("candidate.jsonl").each_line.lazy.map { |line| JSON.parse(line) }
        cases = EntityCorpus.validate!(rows, expected_split: "candidate")
        ActiveRecord::Base.while_preventing_writes do
          outcomes = cases.map do |entry|
            raise ArgumentError, "unsupported entity stage" unless entry.stage == "record_resolution"
            book = books.fetch(entry.book_id)
            lookup = Lookup.new(user: book.user, context: Context.new(Date.new(2026, 12, 1)), resolver: nil, urls: nil)
            record, question = lookup.resolve(entry.entity_kind, entry.text)
            refs = book.references.fetch(entry.entity_kind)
            actual = if record
              EntityCorpus::Outcome.new(status: "found", ref: refs.fetch(record.id.to_s), candidates: [])
            else
              # Validate every option's fixture ownership, even fallback suggestions
              # shown with a missing result. An unrecognized id fails the run.
              choices = question.fetch(:options).map { |option| refs.fetch(option.fetch(:value)) }.sort
              ambiguous = %w[ambiguous recurring_rule_ambiguous].include?(question.fetch(:code))
              EntityCorpus::Outcome.new(status: ambiguous ? "clarify" : "missing", ref: nil, candidates: ambiguous ? choices : [])
            end
            correct = actual.status == entry.expect.status && actual.ref == entry.expect.ref && actual.candidates == entry.expect.candidates.sort
            {id: entry.id, kind: entry.entity_kind, correct: correct}
          end
          {version: "billie-domain-entity-eval/1", split: "candidate", cases: outcomes.size, correct: outcomes.count { |row| row[:correct] },
           failures: outcomes.reject { |row| row[:correct] }.pluck(:id), by_kind: outcomes.group_by { |row| row[:kind] }.transform_values(&:size)}
        end
      end
    end
  end
end
