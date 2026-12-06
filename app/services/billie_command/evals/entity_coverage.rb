module BillieCommand
  module Evals
    # Counts authoring metadata only. A sealed inventory may omit expected_status.
    # Case correctness, coverage of real traffic, and release review require
    # independent evidence outside this inventory.
    module EntityCoverage
      CASE_TARGET = 800
      LINEAGE = EntityCorpus::LINEAGE_FIELDS
      STRATA = %w[expected_status stage entity_kind locale split].freeze
      FIELDS = (["id"] + LINEAGE + STRATA).freeze
      REQUIRED = (FIELDS - ["expected_status"]).freeze

      module_function

      def candidate_inventory
        roots = [EntityRunner::ROOT, DomainEntityRunner::ROOT,
          TransactionEntityRunner::ROOT, BudgetEntityRunner::ROOT,
          TagEntityRunner::ROOT, ReceivableEntityRunner::ROOT, InstitutionEntityRunner::ROOT]
        records = roots.flat_map do |root|
          root.join("candidate.jsonl").each_line.map { |line| JSON.parse(line) }
        end
        cases = EntityCorpus.validate!(records, expected_split: "candidate")
        inventory = cases.map do |entry|
          entry.to_h.stringify_keys.slice(*EntityCoverage::REQUIRED)
            .merge("expected_status" => entry.expect.status)
        end
        summarize(inventory)
      end

      def summarize(rows)
        cases = {}
        splits_by_lineage = LINEAGE.to_h { |field| [field, {}] }
        rows.each do |row|
          unless row.is_a?(Hash) && (row.keys - FIELDS).empty? && REQUIRED.all? { |field| row.key?(field) }
            raise ArgumentError, "expected entity inventory metadata only"
          end
          if row.any? { |_, value| !value.is_a?(String) || value.strip.empty? }
            raise ArgumentError, "empty or invalid entity inventory metadata"
          end
          id = row.fetch("id")
          if cases.key?(id) && cases.fetch(id) != row
            raise ArgumentError, "conflicting metadata for a duplicate case"
          end
          split = row.fetch("split")
          raise ArgumentError, "unknown entity inventory split" unless EntityCorpus::SPLITS.include?(split)
          splits_by_lineage.each do |field, index|
            previous_split = index[row.fetch(field)] ||= split
            raise ArgumentError, "#{field} crosses splits" unless previous_split == split
          end
          cases[id] ||= row.dup
        end

        records = cases.values
        distinct = LINEAGE.to_h { |field| [field, records.map { |row| row.fetch(field) }.uniq.size] }
        strata = STRATA.to_h { |field| [field, records.filter_map { |row| row[field] }.tally.sort.to_h] }
        {
          distinct_cases: records.size, distinct_lineage: distinct, counts_by: strata,
          withheld_expected_statuses: records.count { |row| !row.key?("expected_status") },
          case_target: CASE_TARGET, remaining_cases: [CASE_TARGET - records.size, 0].max,
          case_count_target_met: records.size >= CASE_TARGET,
          representativeness: "unassessed", independent_verification: "unassessed", release_approved: false
        }
      end
    end
  end
end
