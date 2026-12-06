require "digest"
require "json"

module BillieCommand
  module Evals
    # Compares sanitized observations from two executions of the same declared
    # sample. Completeness measures receipt of observations, including failures.
    # Only cases with a known cache mode on both sides enter a mode comparison.
    module ModelComparison
      MAX_CASES = 10_000
      ID = /\A[a-zA-Z0-9][a-zA-Z0-9_.:-]*\z/
      MODES = %i[live cached unknown].freeze
      COST_KINDS = %w[actual estimated none unknown].freeze
      Record = Data.define(:mode, :failed, :match, :cost, :cost_kind)

      module_function

      # Bind both runs to the same version and labeled input without writing
      # the original case identifier, text or expected label into the report.
      def case_token(item, version)
        Digest::SHA256.hexdigest(JSON.generate([version, item.to_h]))
      end

      def score(item, plan)
        observed = Array(plan["steps"]).first
        {intent_match: (observed&.fetch("intent", nil) == item.expected_intent if item.expected_intent)}
      end

      def compare(case_ids:, baseline:, candidate:)
        ids = {}
        case_ids.each do |id|
          check_id!(id)
          raise ArgumentError, "invalid sample size or duplicate ID" if ids.size >= MAX_CASES || ids.key?(id)
          ids[id] = true
        end
        raise ArgumentError, "empty sample" if ids.empty?
        before = index(baseline, ids)
        after = index(candidate, ids)
        pairs = (before.keys & after.keys).map { |id| [before.fetch(id), after.fetch(id)] }
        classifications = pairs.group_by do |left, right|
          if left.mode == :unknown || right.mode == :unknown
            :unknown
          elsif left.mode == right.mode
            left.mode
          else
            :mixed
          end
        end
        {
          complete: before.size == ids.size && after.size == ids.size, expected_cases: ids.size,
          baseline: run_summary(before, ids), candidate: run_summary(after, ids),
          paired: {observed: pairs.size, mixed_mode: classifications.fetch(:mixed, []).size,
                   unknown_mode: classifications.fetch(:unknown, []).size,
                   live: pair_summary(classifications.fetch(:live, [])), cached: pair_summary(classifications.fetch(:cached, []))}
        }
      end

      def index(rows, ids)
        records = {}
        rows.each do |raw|
          raise ArgumentError, "expected a case record" unless raw.is_a?(Hash)
          id = raw.fetch(:case_id) { raw["case_id"] }
          check_id!(id)
          raise ArgumentError, "unexpected or duplicate observed ID" unless ids.key?(id) && !records.key?(id)
          fields = %i[cached error intent_match cost_micros cost_kind].to_h { |key| [key, raw.fetch(key) { raw[key.to_s] }] }
          unless [true, false, nil].include?(fields[:cached]) && [true, false, nil].include?(fields[:intent_match])
            raise ArgumentError, "invalid case flags"
          end
          mode = {true => :cached, false => :live, nil => :unknown}.fetch(fields[:cached])
          cost = fields[:cost_micros]
          kind = fields[:cost_kind] || "unknown"
          cost_valid = COST_KINDS.include?(kind) && (cost.nil? || (cost.is_a?(Integer) && cost >= 0)) && !(kind == "none" && cost && cost != 0)
          raise ArgumentError, "invalid case cost" unless cost_valid
          failed = !fields[:error].nil?
          records[id] = Record.new(mode: mode, failed: failed, match: failed ? nil : fields[:intent_match],
            cost: (kind == "unknown") ? nil : cost, cost_kind: kind)
        end
        records
      end

      def run_summary(rows, ids)
        groups = rows.values.group_by(&:mode)
        {complete: rows.size == ids.size, observed: rows.size, missing_ids: ids.keys - rows.keys, failures: rows.values.count(&:failed),
         by_mode: MODES.to_h do |mode|
           records = groups.fetch(mode, [])
           failures, completed = records.partition(&:failed)
           [mode, {observed: records.size, failures: failures.size, cost: costs(records),
                   failed_cost: costs(failures), completed_cost: costs(completed)}]
         end}
      end

      # Known subtotals can be inspected when a failure had unreported usage.
      # The total for the observed set is withheld whenever a component is unknown.
      def costs(rows)
        unknown = rows.count { |row| row.cost.nil? }
        {known_actual_micros: rows.select { |row| row.cost_kind == "actual" }.sum { |row| row.cost.to_i },
         known_estimated_micros: rows.select { |row| row.cost_kind == "estimated" }.sum { |row| row.cost.to_i },
         unknown_cases: unknown, total_micros: unknown.zero? ? rows.sum(&:cost) : nil}
      end

      def pair_summary(pairs)
        scored = pairs.select { |left, right| !left.match.nil? && !right.match.nil? }
        gained = scored.count { |left, right| !left.match && right.match }
        lost = scored.count { |left, right| left.match && !right.match }
        {cases: pairs.size, scoreable: scored.size, intent_improved: gained, intent_regressed: lost,
         intent_unchanged: scored.size - gained - lost,
         new_failures: pairs.count { |left, right| !left.failed && right.failed },
         recovered: pairs.count { |left, right| left.failed && !right.failed },
         baseline_cost: costs(pairs.map(&:first)), candidate_cost: costs(pairs.map(&:last))}
      end

      def check_id!(id)
        raise ArgumentError, "invalid case ID" unless id.is_a?(String) && id.bytesize.between?(1, 128) && id.ascii_only? && ID.match?(id)
      end

      private_class_method :index, :run_summary, :costs, :pair_summary, :check_id!
    end
  end
end
