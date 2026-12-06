module BillieCommand
  module Evals
    # Grades which canonical institution (packages/finance-core/schema/institutions.json) and which currency the
    # production account-description extractor (Intelligence::AccountDescription) gives the accounts a sentence
    # describes. The input is the whole sentence, so this stage includes extraction. No provider, database or
    # financial write is involved.
    #
    # Outcomes: "abstain" when the sentence describes no account; for kind "institution", "found" with the
    # registry id when every described account names the same institution and "missing" when none names one;
    # for kind "currency", "found" with the lower-case ISO code of the described account (stated, or inferred
    # from the institution or the book). Several different institutions or currencies are reported as
    # "clarify" with all of them.
    module InstitutionEntityRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/institution_entities/v1")
      # Known open gaps, by case id (reported, not hidden): an institution named after the account word
      # ("a mortgage with Wells Fargo", "a savings account at Citi") is not attached, and "add my Amex credit
      # card ..." describes nothing yet. Any other miss is a regression.
      KNOWN_OPEN = %w[dv_inst_048 dv_inst_066 dv_inst_067].freeze
      ACCOUNT_OPERATIONS = %w[account.create credit_facility.create].freeze
      TODAY = "2026-12-01"

      module_function

      def run
        cases = EntityCorpus.validate!(ROOT.join("candidate.jsonl").each_line.map { |line| JSON.parse(line) }, expected_split: "candidate")
        books = JSON.parse(ROOT.join("books.json").read)
        outcomes = cases.map do |entry|
          raise ArgumentError, "unsupported description case" unless entry.stage == "account_description" && %w[institution currency].include?(entry.entity_kind)
          book = books.fetch(entry.book_id)
          describer = Intelligence::AccountDescription.new(book_currency: book.fetch("book_currency"), locale: book.fetch("locale"), today: TODAY)
          actual = observe(entry.entity_kind, describer.call(entry.text).first)
          expected = entry.expect
          correct = actual.status == expected.status && actual.ref == expected.ref && actual.candidates == expected.candidates.sort
          {id: entry.id, kind: entry.entity_kind, locale: entry.locale, correct: correct}
        end
        {version: "billie-institution-entity-eval/1", split: "candidate", cases: outcomes.size, correct: outcomes.count { |row| row[:correct] },
         by_kind: summary(outcomes, :kind), by_locale: summary(outcomes, :locale), failures: outcomes.reject { |row| row[:correct] }.pluck(:id)}
      end

      def observe(kind, operations)
        accounts = operations.select { |op| ACCOUNT_OPERATIONS.include?(op["operation"]) }
        return EntityCorpus::Outcome.new(status: "abstain", ref: nil, candidates: []) if accounts.empty?
        values = if kind == "institution"
          labels = accounts.filter_map { |op| op.dig("fields", "institution", "value").presence }.uniq
          labels.flat_map { |label| institution_ids.fetch(label, ["unregistered"]) }.uniq
        else
          accounts.filter_map { |op| op.dig("fields", "currency", "value").presence&.downcase }.uniq
        end
        return EntityCorpus::Outcome.new(status: "missing", ref: nil, candidates: []) if values.empty?
        return EntityCorpus::Outcome.new(status: "found", ref: values.first, candidates: []) if values.one?
        EntityCorpus::Outcome.new(status: "clarify", ref: nil, candidates: values.sort)
      end

      # Every label the extractor may show for an institution, back to its registry id(s).
      def institution_ids
        @institution_ids ||= Intelligence::AccountDescription::INSTITUTIONS.each_with_object({}) do |institution, index|
          [institution.en, institution.zh].compact.uniq.each { |label| (index[label] ||= []) << institution.id }
        end
      end

      def summary(outcomes, key)
        outcomes.group_by { |row| row[key] }.transform_values { |rows| {cases: rows.size, correct: rows.count { |row| row[:correct] }} }
      end

      private_class_method :observe, :institution_ids, :summary
    end
  end
end
