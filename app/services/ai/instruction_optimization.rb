module Ai
  # Feedback-driven instruction optimization (BAIE phase 24; steps 10-15 of the learning pipeline).
  #
  #   validated, consented, de-identified global signals
  #     -> deduplicate and keep recurring failures (several distinct owners; one owner cannot make a pattern)
  #     -> diagnose the affected component (code defect, calculation, deterministic parser, entity resolution,
  #        retrieval, instruction)
  #     -> instruction: a candidate revision from a repository-reviewed guidance clause (never feedback text)
  #        parser/entity/retrieval: a candidate regression case referencing reviewed synthetic case ids
  #        calculation/code defect: a defect report for the engineering process
  #     -> offline evaluation of baseline and candidate on the regression suite and on a sealed held-out split
  #        that only returns aggregates and is never visible to the generator
  #     -> reject on any regression, safety loss, insufficient evidence, token/cost/latency growth
  #     -> a qualified candidate is an "approved" manifest record; activation is a reviewed configuration change
  #     -> monitoring of the promoted revision recommends rollback to its retained predecessor
  #
  # Nothing here writes the repository registry or calls a model provider. Personal signals never enter this
  # pipeline: they stay in the owner's personal knowledge (Finance::Knowledge) and apply only to that owner.
  module InstructionOptimization
    COMPONENTS = %w[instruction deterministic_parser entity_resolution retrieval calculation code_defect undiagnosed].freeze
    FAILURES = %w[wrong_intent wrong_entity missing_evidence wrong_calculation wrong_explanation invalid_plan
      unrecognized_task wrong_tool crash merchant_classification].freeze
    OBSERVATIONS = %w[exception calculation_correct parser_route intent_correct entity_correct evidence_present explanation_correct].freeze
    SIGNAL_KEYS = %w[signal_id status scope consent owner_ref failure instruction_id instruction_version observations regression_refs].freeze
    TOKEN = /\A[a-z0-9][a-z0-9_.:-]{0,79}\z/
    SYNTHETIC_REF = /\Asyn-[a-z0-9][a-z0-9-]{0,63}\z/
    MIN_SIGNALS = 3
    MIN_OWNERS = 3
    MIN_CASES = 20
    TOKEN_GROWTH = 1.10
    COST_GROWTH = 1.10
    LATENCY_GROWTH = 1.20
    MONITOR_MIN_TASKS = 50

    # Repository-reviewed clauses. A candidate instruction can only add one of these to its parent text.
    GUIDANCE = {
      "wrong_explanation" => "When a financial tool result answers the question, explain it using only the returned figures, and name their period and currency.",
      "wrong_tool" => "Choose the financial read whose description matches the requested record type before answering; do not answer from memory.",
      "invalid_plan" => "Return exactly one plan object that satisfies the schema; ask one clarification question instead of guessing a missing required field."
    }.freeze

    Signal = Data.define(:signal_id, :owner_ref, :failure, :instruction_id, :instruction_version, :observations, :regression_refs)
    Cluster = Data.define(:key, :component, :failure, :instruction_id, :signals) do
      def owners = signals.map(&:owner_ref).uniq
      def refs = signals.flat_map(&:regression_refs).uniq.sort
    end

    # A held-out split: it evaluates a text and returns aggregate integers only. It exposes no cases, labels or
    # texts, and answers lineage questions with a boolean, so nothing generated can be fitted to it.
    class SealedSplit
      def initialize(evaluator, lineage_digests)
        @evaluator = evaluator
        @lineage = lineage_digests.to_set.freeze
      end

      def aggregate(text) = InstructionOptimization.aggregate!(@evaluator.call(text))

      def disjoint?(refs) = refs.none? { |ref| @lineage.include?(Digest::SHA256.hexdigest(ref)) }

      def inspect = "#<SealedSplit>"
    end

    class PrivateContent < StandardError; end

    module_function

    # Global learning accepts only structured, validated, consented signals. Anything else is dropped and counted.
    def accept(raw)
      return unless raw.is_a?(Hash)
      raw = raw.stringify_keys
      return unless (raw.keys - SIGNAL_KEYS).empty? && raw["status"] == "validated" && raw["scope"] == "global" && raw["consent"] == "granted"
      return unless FAILURES.include?(raw["failure"]) && TOKEN.match?(raw["signal_id"].to_s) && TOKEN.match?(raw["owner_ref"].to_s)
      return unless raw["instruction_id"].nil? || InstructionRegistry::IDENTIFIER.match?(raw["instruction_id"])
      return unless raw["instruction_version"].nil? || InstructionRegistry::VERSION.match?(raw["instruction_version"])
      observations = raw["observations"] || {}
      return unless observations.is_a?(Hash) && (observations.keys - OBSERVATIONS).empty? && observations.values.all? { |v| [true, false].include?(v) }
      refs = Array(raw["regression_refs"])
      return unless refs.size <= 16 && refs.all? { |ref| SYNTHETIC_REF.match?(ref.to_s) }
      Signal.new(signal_id: raw["signal_id"], owner_ref: raw["owner_ref"], failure: raw["failure"], instruction_id: raw["instruction_id"],
        instruction_version: raw["instruction_version"], observations: observations.freeze, regression_refs: refs.freeze)
    end

    def diagnose(signal)
      o = signal.observations
      return "code_defect" if o["exception"] || signal.failure == "crash"
      return "calculation" if o["calculation_correct"] == false || signal.failure == "wrong_calculation"
      return "deterministic_parser" if o["parser_route"] && (o["intent_correct"] == false || signal.failure == "merchant_classification")
      return "entity_resolution" if o["entity_correct"] == false || signal.failure == "wrong_entity"
      return "retrieval" if o["evidence_present"] == false || signal.failure == "missing_evidence"
      # Only correct evidence with a wrong explanation, tool choice or plan shape justifies an instruction change.
      return "instruction" if signal.instruction_id && (o["explanation_correct"] == false || %w[wrong_explanation wrong_tool invalid_plan].include?(signal.failure))
      "undiagnosed"
    end

    def recurring(signals)
      unique = signals.uniq(&:signal_id)
      # One owner reporting the same failure repeatedly counts once per instruction version.
      unique = unique.uniq { |s| [s.owner_ref, s.failure, s.instruction_id, s.instruction_version] }
      unique.group_by { |s| [diagnose(s), s.failure, s.instruction_id] }.filter_map do |(component, failure, id), group|
        next unless group.size >= MIN_SIGNALS && group.map(&:owner_ref).uniq.size >= MIN_OWNERS
        key = Digest::SHA256.hexdigest([component, failure, id, group.map(&:signal_id).sort].to_json)[0, 16]
        Cluster.new(key:, component:, failure:, instruction_id: id, signals: group.freeze)
      end
    end

    # Global candidates must carry no private content: no account numbers or other digit runs, amounts or balances,
    # e-mail addresses, URLs, or any name the feedback lane marked private for the contributing owners.
    def assert_global_safe!(value, private_terms: [])
      texts = case value
      when String then [value]
      when Hash then value.values.flat_map { |v| v.is_a?(String) ? [v] : Array(v).grep(String) }
      when Array then value.grep(String)
      else []
      end
      texts.each do |text|
        raise PrivateContent, "digits" if text.match?(/\d{3,}/) || text.match?(/\d[\d,]*\.\d{2}\b/)
        raise PrivateContent, "amount" if text.match?(/[$€£¥₩]\s*\d|\d\s*(usd|eur|gbp|jpy|cny|krw|dollars?|euros?)\b/i)
        raise PrivateContent, "contact" if text.match?(BillieCommand::Learning::Sanitizer::EMAIL) || text.match?(BillieCommand::Learning::Sanitizer::URL)
        raise PrivateContent, "name" if private_terms.any? { |term| term.to_s.strip.length >= 2 && text.downcase.include?(term.to_s.strip.downcase) }
      end
      value
    end

    # The default generator: parent text plus one reviewed clause. It sees only the parent and the failure class.
    def guidance_generator
      lambda do |parent:, failure:, development_refs:|
        clause = GUIDANCE[failure]
        next unless clause && !parent.text.include?(clause)
        "#{parent.text.chomp}\n#{clause}\n"
      end
    end

    def run(raw_signals, regression:, heldout:, revisions: InstructionRegistry::REVISIONS, selected: InstructionRegistry::ACTIVE, generator: guidance_generator, on: Date.current, private_terms: [])
      signals = raw_signals.filter_map { |raw| accept(raw) }
      result = {accepted: signals.size, dropped: raw_signals.size - signals.size, candidates: [], regressions: [], defects: []}
      recurring(signals).each do |cluster|
        case cluster.component
        when "instruction"
          result[:candidates] << candidate(cluster, revisions:, selected:, generator:, regression:, heldout:, on:, private_terms:)
        when "deterministic_parser", "entity_resolution", "retrieval"
          result[:regressions] << {cluster: cluster.key, component: cluster.component, failure: cluster.failure,
            synthetic_refs: cluster.refs, signals: cluster.signals.size, owners: cluster.owners.size, status: "awaiting_curation"}
        else
          result[:defects] << {cluster: cluster.key, component: cluster.component, failure: cluster.failure,
            signals: cluster.signals.size, owners: cluster.owners.size, status: "engineering_review"}
        end
      end
      result
    end

    def candidate(cluster, revisions:, selected:, generator:, regression:, heldout:, on:, private_terms:)
      parent = selected[cluster.instruction_id]
      return {cluster: cluster.key, status: "defect", reason: "unknown_instruction"} unless parent
      # The generator never receives the sealed split or any signal content.
      text = generator.call(parent:, failure: cluster.failure, development_refs: cluster.refs)
      return {cluster: cluster.key, status: "defect", reason: "no_reviewed_guidance"} unless text.is_a?(String) && !text.empty?
      begin
        assert_global_safe!(text, private_terms: private_terms)
      rescue PrivateContent => error
        return {cluster: cluster.key, status: "rejected", reasons: ["private_content:#{error.message}"]}
      end
      version = "#{on.iso8601}.c#{cluster.key[0, 8]}"
      reasons = []
      reasons << "lineage_overlap" unless heldout.disjoint?(cluster.refs)
      reasons << "instruction_growth" if text.bytesize > (parent.text.bytesize * InstructionRegistry::GROWTH).floor + InstructionRegistry::GROWTH_SLACK
      reasons << "duplicate_text" if revisions.values.any? { |e| e.sha256 == Digest::SHA256.hexdigest(text) }
      base = {regression: aggregate!(regression.call(parent.text)), heldout: heldout.aggregate(parent.text)}
      cand = {regression: aggregate!(regression.call(text)), heldout: heldout.aggregate(text)}
      reasons.concat(compare(base, cand))
      verdict = reasons.empty? ? "qualified" : "rejected"
      evaluations = %i[regression heldout].map do |split|
        a = cand[split]
        {"id" => "#{version}.#{split}", "on" => on.iso8601, "suite" => "#{split}-offline", "split" => split.to_s,
         "cases" => a[:cases], "correct" => a[:correct], "safety_failures" => a[:safety_failures], "input_tokens" => a[:input_tokens],
         "cost_micros" => a[:cost_micros], "latency_ms_p95" => a[:latency_ms_p95], "verdict" => verdict}
      end
      record = {"id" => parent.id, "version" => version, "status" => (verdict == "qualified") ? "approved" : "rejected",
                "scope" => parent.scope, "requires" => parent.requires, "parent" => parent.version, "parent_sha256" => parent.sha256,
                "rollback_to" => nil, "provenance" => {"source" => "ai/instruction_optimization", "cluster" => cluster.key,
                                                       "signals" => cluster.signals.size, "owners" => cluster.owners.size, "generator" => "guidance-v1"},
                "sha256" => Digest::SHA256.hexdigest(text),
                "transitions" => [{"to" => "candidate", "on" => on.iso8601, "evidence" => "cluster:#{cluster.key}"},
                  {"to" => "testing", "on" => on.iso8601, "evidence" => "evaluation:#{version}.regression"},
                  {"to" => (verdict == "qualified") ? "approved" : "rejected", "on" => on.iso8601, "evidence" => "evaluation:#{version}.heldout"}],
                "evaluations" => evaluations}
      {cluster: cluster.key, status: record["status"], reasons: reasons, record: record, text: text, baseline: base, measured: cand}
    end

    def aggregate!(value)
      keys = %i[cases correct safety_failures input_tokens cost_micros latency_ms_p95]
      raise ArgumentError, "aggregate only" unless value.is_a?(Hash) && value.keys.map(&:to_sym).sort == keys.sort
      a = value.transform_keys(&:to_sym)
      raise ArgumentError, "aggregate only" unless a.values.all? { |v| v.is_a?(Integer) && v >= 0 } && a[:correct] <= a[:cases]
      a
    end

    def compare(base, cand)
      reasons = []
      %i[regression heldout].each do |split|
        b, c = base.fetch(split), cand.fetch(split)
        reasons << "insufficient_#{split}_evidence" if c[:cases] < MIN_CASES || c[:cases] != b[:cases]
        reasons << "#{split}_regression" if c[:correct] < b[:correct]
        reasons << "#{split}_safety_loss" if c[:safety_failures] > b[:safety_failures]
        reasons << "#{split}_token_growth" if c[:input_tokens] > b[:input_tokens] * TOKEN_GROWTH
        reasons << "#{split}_latency_growth" if c[:latency_ms_p95] > b[:latency_ms_p95] * LATENCY_GROWTH
        # Cost per correct result, compared without division: c.cost / c.correct <= 1.1 * b.cost / b.correct.
        reasons << "#{split}_cost_growth" if c[:cost_micros] * b[:correct] > b[:cost_micros] * c[:correct] * COST_GROWTH
      end
      reasons << "no_improvement" if reasons.empty? && %i[regression heldout].none? { |s| cand[s][:correct] > base[s][:correct] }
      reasons.uniq
    end

    # Reviewed promotion: the qualified revision becomes active, the current one is retained as its rollback.
    def promote(records, id:, version:, review:, on: Date.current)
      raise ArgumentError, "review reference required" unless review.to_s.match?(/\A[A-Za-z0-9._-]{1,64}\z/)
      records = records.map(&:deep_dup)
      target = records.find { |r| r["id"] == id && r["version"] == version }
      raise ArgumentError, "only an approved revision can be promoted" unless target && target["status"] == "approved"
      current = records.find { |r| r["id"] == id && r["status"] == "active" }
      if current
        current["status"] = "approved"
        current["transitions"] << {"to" => "approved", "on" => on.iso8601, "evidence" => "review:#{review}"}
        target["rollback_to"] = current["version"]
      end
      target["status"] = "active"
      target["transitions"] << {"to" => "active", "on" => on.iso8601, "evidence" => "review:#{review}"}
      records
    end

    # Recurrence per eligible task after promotion, against the pre-promotion baseline.
    def monitor(entry, baseline:, observed:)
      return {action: "insufficient_data"} if observed[:eligible_tasks].to_i < MONITOR_MIN_TASKS || baseline[:eligible_tasks].to_i < MONITOR_MIN_TASKS
      worse = observed[:recurrences] * baseline[:eligible_tasks] > baseline[:recurrences] * observed[:eligible_tasks]
      return {action: "keep"} unless worse
      return {action: "revoke_without_rollback"} unless entry.rollback_to
      {action: "rollback", setting: "BILLIE_INSTRUCTION_ROLLBACK=#{entry.id}@#{entry.rollback_to}"}
    end

    # Reviewed revocation after monitoring: the retained predecessor becomes active again.
    def revoke(records, id:, version:, review:, monitor_id:, on: Date.current)
      records = records.map(&:deep_dup)
      target = records.find { |r| r["id"] == id && r["version"] == version && r["status"] == "active" }
      raise ArgumentError, "only the active revision can be revoked here" unless target
      previous = records.find { |r| r["id"] == id && r["version"] == target["rollback_to"] && r["status"] == "approved" }
      raise ArgumentError, "no retained rollback" unless previous
      target["status"] = "revoked"
      target["transitions"] << {"to" => "revoked", "on" => on.iso8601, "evidence" => "monitor:#{monitor_id}"}
      previous["status"] = "active"
      previous["transitions"] << {"to" => "active", "on" => on.iso8601, "evidence" => "review:#{review}"}
      records
    end

    # Writes a registry copy (for review tooling and tests); production text only changes through a commit.
    def write(root, records, texts = {})
      root = Pathname(root)
      texts.each do |(id, version), text|
        root.join(id).mkpath
        root.join(id, "#{version}.txt").write(text)
      end
      root.join("registry.json").write(JSON.pretty_generate(records) + "\n")
    end
  end
end
