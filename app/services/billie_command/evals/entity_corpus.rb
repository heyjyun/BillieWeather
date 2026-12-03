module BillieCommand
  module Evals
    # Validates the separate entity-resolution corpus before any split is selected.
    # Callers supply synthetic JSON records, including the book and authoring lineage.
    module EntityCorpus
      class Invalid < ArgumentError; end

      Case = Data.define(:id, :split, :book_id, :incident_id, :variant_family, :locale, :entity_kind, :stage, :text, :expect)
      Outcome = Data.define(:status, :ref, :candidates)
      MAX_CASES = 10_000
      MAX_TEXT_BYTES = 2_000
      MAX_CANDIDATES = 50
      FIELDS = Case.members.map(&:to_s).freeze
      TOKEN = /\A[a-z][a-z0-9._-]{0,79}\z/
      LOCALE = /\A[a-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,3}\z/
      SPLITS = %w[train candidate heldout].freeze
      LINEAGE_FIELDS = %w[book_id incident_id variant_family].freeze

      module_function

      # IDs must be globally unique. Cases in one split may share their book,
      # incident or paraphrase family; any such overlap between splits is leakage.
      def validate!(rows, expected_split: nil)
        reject!(0, "unknown expected split") unless expected_split.nil? || SPLITS.include?(expected_split)
        ids = {}
        lineage = (LINEAGE_FIELDS + ["text"]).to_h { |field| [field, {}] }
        cases = []
        rows.each do |row|
          ordinal = cases.size + 1
          reject!(ordinal, "corpus exceeds case limit") if ordinal > MAX_CASES
          reject!(ordinal, "invalid record fields") unless row.is_a?(Hash) && row.size == FIELDS.size && FIELDS.all? { |field| row.key?(field) }
          reject!(ordinal, "unknown split") unless SPLITS.include?(row["split"])
          reject!(ordinal, "unexpected split") if expected_split && row["split"] != expected_split
          %w[id book_id incident_id variant_family entity_kind stage].each { |field| token!(row[field], ordinal, field) }
          reject!(ordinal, "invalid locale") unless string?(row["locale"], 36) && LOCALE.match?(row["locale"])
          text = row["text"]
          reject!(ordinal, "invalid text") unless string?(text, MAX_TEXT_BYTES)
          normalized = text.unicode_normalize(:nfkc).downcase(:fold).gsub(/[[:space:]]+/, " ").strip
          reject!(ordinal, "empty text") if normalized.empty?

          if (prior = ids[row["id"]])
            reject!(ordinal, "duplicate id from case #{prior}")
          end
          ids[row["id"]] = ordinal
          lineage.each do |field, index|
            value = (field == "text") ? normalized : row[field]
            prior_split, prior_case = index[value]
            reject!(ordinal, "#{field} crosses splits with case #{prior_case}") if prior_split && prior_split != row["split"]
            index[value] ||= [row["split"].dup.freeze, ordinal]
          end
          fields = row.except("expect").transform_keys(&:to_sym).transform_values { |value| value.dup.freeze }
          cases << Case.new(**fields, expect: outcome!(row["expect"], ordinal))
        end
        reject!(0, "empty corpus") if cases.empty?
        cases.freeze
      end

      def outcome!(value, ordinal)
        reject!(ordinal, "invalid expected outcome") unless value.is_a?(Hash)
        status = value["status"]
        case status
        when "found"
          reject!(ordinal, "found requires exactly one ref") unless value.size == 2 && value.key?("ref")
          ref = token!(value["ref"], ordinal, "expected ref")
        when "clarify"
          refs = value["candidates"]
          reject!(ordinal, "clarify requires a bounded candidate set") unless value.size == 2 && refs.is_a?(Array) && refs.size.between?(2, MAX_CANDIDATES)
          candidates = refs.map { |candidate| token!(candidate, ordinal, "expected candidate").dup.freeze }
          reject!(ordinal, "duplicate expected candidate") unless candidates.uniq.size == candidates.size
        when "missing", "incompatible", "abstain"
          reject!(ordinal, "unexpected outcome arguments") unless value.size == 1
        else
          reject!(ordinal, "unknown expected status")
        end
        Outcome.new(status: status.dup.freeze, ref: ref&.dup&.freeze, candidates: (candidates || []).freeze)
      end
      private_class_method :outcome!

      def token!(value, ordinal, field)
        reject!(ordinal, "invalid #{field}") unless string?(value, 80) && TOKEN.match?(value)
        value
      end
      private_class_method :token!

      def string?(value, byte_limit)
        value.is_a?(String) && value.bytesize.between?(1, byte_limit) &&
          [Encoding::UTF_8, Encoding::US_ASCII].include?(value.encoding) && value.valid_encoding?
      end
      private_class_method :string?

      def reject!(ordinal, reason)
        raise Invalid, "entity corpus case #{ordinal}: #{reason}"
      end
      private_class_method :reject!
    end
  end
end
