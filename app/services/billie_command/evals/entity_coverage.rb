module BillieCommand
  module Evals
    # Counts authoring metadata only. A sealed inventory may omit expected_status.
    # Case correctness, coverage of real traffic, and release review require
    # independent evidence outside this inventory.
    module EntityCoverage
      CASE_TARGET = 800
      LINEAGE = %w[book_id incident_id variant_family].freeze
      STRATA = %w[expected_status stage entity_kind locale split].freeze
      FIELDS = (["id"] + LINEAGE + STRATA).freeze
      REQUIRED = (FIELDS - ["expected_status"]).freeze

      module_function

      def summarize(rows)
        cases = {}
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
