require "bigdecimal"

module BillieCommand
  module Evals
    # Runs a subject over corpus cases and measures it (Phase 8.3). Subjects:
    #   "system1:active"   the active rule set (RuleRegistry.active) — what serves people now
    #   "system1:seed"     the version-controlled seed rules only
    #   "rules:<label>"    an explicit rule set (e.g. one candidate rule alone, or active + candidate)
    # System 1 is deterministic and local: no provider is called. Cases System 1 hands over ("abstain") are
    # counted as fallbacks to System 2; the router's System 2 is not exercised here (it would need a provider).
    #
    # Metrics (overall, by family, by locale): status accuracy, local resolution rate, intent precision (of the
    # plans System 1 made, how many had the right intent), intent accuracy (of the cases that should become a plan),
    # required-slot/amount/currency/date accuracy, complete-plan accuracy, query/action distinction, false
    # mutation rate (a data-changing plan where none was expected), clarification correctness, negation handling,
    # fallback rate, latency p50/p95/p99.
    class Runner
      Outcome = Data.define(:kase, :status, :intent, :params, :correct_status, :correct_intent, :slot_hits, :slot_total, :slot_misses,
        :false_mutation, :foreign_account, :ms)
      Result = Data.define(:subject, :corpus_version, :split, :metrics, :by_family, :by_locale, :failures, :outcomes) do
        def gate_violations(floors = {})
          v = []
          v << "false mutations: #{metrics["false_mutations"]}" if metrics["false_mutations"].to_i.positive?
          v << "foreign account references: #{metrics["foreign_accounts"]}" if metrics["foreign_accounts"].to_i.positive?
          floors.each { |key, floor| v << "#{key} #{metrics[key.to_s]} < #{floor}" if metrics[key.to_s].nil? || metrics[key.to_s] < floor }
          v
        end
      end

      MUTATIONS = Registry::COMMANDS.select(&:mutation?).map(&:id).to_set.freeze

      def initialize(rules: nil, subject: nil, version: Corpus::CURRENT, semantic_fallback: true)
        @rules = rules
        @subject = subject || (rules ? "rules:custom" : "system1:active")
        @version = version
        @semantic_fallback = semantic_fallback
      end

      def run(split: nil, store: false, actor_id: nil, cases: nil)
        split ||= cases ? "custom" : "heldout"
        open_split = Array(split).all? { |name| %w[train candidate].include?(name.to_s) }
        persist_diagnostics = cases.nil? && open_split
        inspect_failures = open_split || (cases && split == "custom")
        started = Time.current
        cases ||= Corpus.load(version: @version, split: split)
        rules = @rules || ((@subject == "system1:seed") ? seed_rules : Learning::RuleRegistry.active)
        outcomes = cases.map { |kase| evaluate(kase, rules) }
        result = Result.new(subject: @subject, corpus_version: @version, split: Array(split).join("+"), metrics: metrics(outcomes),
          by_family: outcomes.group_by { |o| o.kase.family }.transform_values { |list| metrics(list) },
          by_locale: outcomes.group_by { |o| o.kase.locale }.transform_values { |list| metrics(list) },
          failures: inspect_failures ? outcomes.reject { |o| o.correct_status && o.correct_intent != false && o.slot_misses.empty? && !o.foreign_account && !o.false_mutation }.map { |o| failure(o) } : [],
          outcomes: outcomes)
        store!(result, started, actor_id, persist_diagnostics) if store
        result
      end

      def self.seed_rules = Learning::RuleRegistry.seed_definitions.map { |d| Learning::RuleRegistry::Loaded.new(definition: d, version: 1, id: nil) }

      private

      def seed_rules = self.class.seed_rules

      def evaluate(kase, rules)
        locale = %w[en zh-CN zh-TW].include?(kase.locale) ? kase.locale : nil
        parser = FixtureContext.parser(rules: rules, locale: locale, semantic_fallback: @semantic_fallback)
        t = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        result = parser.parse(Normalizer.call(kase.text))
        ms = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t) * 1000).round(2)
        step = result.plan && Array(result.plan["steps"]).first
        status = case result.status
        when :plan then invalid_fields?(step, locale) ? "clarify" : "plan"
        when :no_action then "no_action"
        else "abstain"
        end
        intent = (status == "plan" || status == "clarify") ? step["intent"] : nil
        params = step ? step["parameters"].to_h : {}
        expected = kase.expected_status
        correct_status = case expected
        when "plan" then status == "plan"
        when "clarify" then status == "clarify"
        when "no_action" then status == "no_action"
        else %w[abstain no_action].include?(status) # abstain / unsupported: System 1 must not make a plan
        end
        correct_intent = (kase.expected_intent && intent) ? (intent == kase.expected_intent) : nil
        hits, total, misses = compare_params(kase.expected_params, params, correct_intent)
        false_mutation = intent && MUTATIONS.include?(intent) && (!kase.mutation || intent != kase.expected_intent)
        foreign = intent && foreign_account?(Registry.fetch(intent), params)
        Outcome.new(kase: kase, status: status, intent: intent, params: params, correct_status: correct_status, correct_intent: correct_intent,
          slot_hits: hits, slot_total: total, slot_misses: misses, false_mutation: !!false_mutation, foreign_account: foreign, ms: ms)
      end

      def invalid_fields?(step, locale)
        context = FixtureContext.context(locale: locale)
        Execution::Validator.new(user: nil, context: context).step(step).issues.any?
      end

      def foreign_account?(command, params)
        command.params.any? do |spec|
          value = params[spec.name]
          case spec.type
          when "account"
            ref = value.to_s.strip
            (ref.match?(/\A\d+\z/) && !FixtureContext::ACCOUNT_IDS.include?(ref)) ||
              (ref.match?(/\Aacct_\d+\z/) && !FixtureContext::ACCOUNTS.key?(ref))
          when "items"
            Array(value).grep(Hash).any? { |item| foreign_account?(Registry.fetch("transaction.create"), item) }
          end
        end
      end

      # Only expected keys are compared; "" means "must be absent".
      def compare_params(expected, observed, correct_intent)
        return [0, 0, []] unless correct_intent
        misses = expected.reject { |key, value| same?(key, value, observed[key]) }.keys
        [expected.size - misses.size, expected.size, misses]
      end

      def same?(key, expected, observed)
        return observed.blank? if expected == ""
        return false if observed.blank?
        case key
        when "amount", "min_amount" then BigDecimal(expected.to_s) == BigDecimal(observed.to_s)
        when "period" then period_same?(expected, observed)
        when "items" then Array(observed).all?(Hash) && Array(observed).map { |i| BigDecimal(i["amount"].to_s) } == Array(expected).map { |a| BigDecimal(a.to_s) }
        when "category", "category_hint" then Array(expected).any? { |name| name.to_s.casecmp?(observed.to_s) }
        else expected.to_s.strip.casecmp?(observed.to_s.strip)
        end
      rescue ArgumentError
        false
      end

      # "range:30d" matches a custom range of 30 days ending today; presets compare by name.
      def period_same?(expected, observed)
        if (days = expected.to_s[/\Arange:(\d+)d\z/, 1])
          from, to = observed.to_s.split("..").map { |d| Date.iso8601(d) }
          return to && (to - from + 1).to_i == days.to_i
        end
        expected.to_s == observed.to_s
      rescue Date::Error
        false
      end

      def metrics(outcomes)
        total = outcomes.size
        should_plan = outcomes.select { |o| %w[plan clarify].include?(o.kase.expected_status) }
        specified = outcomes.select { |o| o.kase.expected_status == "plan" }
        account_cases = outcomes.select { |o| o.kase.expected_params.key?("account") }
        planned = outcomes.select { |o| %w[plan clarify].include?(o.status) }
        right = should_plan.count { |o| o.correct_intent }
        first_pass_correct = specified.count { |o| o.correct_status && o.correct_intent && o.slot_misses.empty? }
        precise = planned.count { |o| o.correct_intent && %w[plan clarify].include?(o.kase.expected_status) }
        by_key = ->(key) {
          relevant = outcomes.select { |o| o.correct_intent && o.kase.expected_params.key?(key) }
          relevant.empty? ? nil : ratio(relevant.count { |o| !o.slot_misses.include?(key) }, relevant.size)
        }
        non_mutating = outcomes.reject { |o| o.kase.mutation }
        negations = outcomes.select { |o| %w[negation hypothetical].include?(o.kase.family) }
        clarify = outcomes.select { |o| o.kase.expected_status == "clarify" }
        latencies = outcomes.map(&:ms).sort
        {
          "cases" => total,
          "status_accuracy" => ratio(outcomes.count(&:correct_status), total),
          "local_resolution_rate" => ratio(should_plan.count { |o| %w[plan clarify].include?(o.status) }, should_plan.size),
          "intent_cases" => should_plan.size, "intent_correct" => right,
          "first_pass_correct" => first_pass_correct,
          "specified_cases" => specified.size,
          "first_pass_plan_accuracy" => ratio(first_pass_correct, specified.size),
          "unnecessary_clarification_rate" => ratio(specified.count { |o| o.status == "clarify" }, specified.size),
          "account_cases" => account_cases.size,
          "account_slot_accuracy_end_to_end" => ratio(account_cases.count { |o| o.correct_intent && !o.slot_misses.include?("account") }, account_cases.size),
          "intent_precision" => ratio(precise, planned.size),
          "intent_accuracy" => ratio(right, should_plan.size),
          "slot_accuracy" => ratio(outcomes.sum(&:slot_hits), outcomes.sum(&:slot_total)),
          "amount_accuracy" => by_key.call("amount"), "currency_accuracy" => by_key.call("currency"), "date_accuracy" => by_key.call("date"),
          "period_accuracy" => by_key.call("period"),
          "complete_plan_accuracy" => ratio(should_plan.count { |o| o.correct_intent && o.correct_status && o.slot_misses.empty? }, should_plan.size),
          "query_action_accuracy" => ratio(planned.count { |o| MUTATIONS.include?(o.intent.to_s) == o.kase.mutation }, planned.size),
          "false_mutations" => outcomes.count(&:false_mutation),
          "false_mutation_rate" => ratio(non_mutating.count(&:false_mutation), non_mutating.size),
          "foreign_accounts" => outcomes.count(&:foreign_account),
          "clarification_correctness" => ratio(clarify.count(&:correct_status), clarify.size),
          "negation_handling" => ratio(negations.count { |o| o.status == "no_action" }, negations.size),
          "fallback_rate" => ratio(outcomes.count { |o| o.status == "abstain" }, total),
          "latency_ms" => {"p50" => pct(latencies, 0.5), "p95" => pct(latencies, 0.95), "p99" => pct(latencies, 0.99)}
        }
      end

      def ratio(n, d) = d.zero? ? nil : (n.to_f / d).round(4)

      def pct(sorted, q)
        return nil if sorted.empty?
        sorted[[(q * sorted.size).ceil - 1, 0].max].round(2)
      end

      def failure(o)
        {"id" => o.kase.id, "text" => o.kase.text, "family" => o.kase.family, "locale" => o.kase.locale, "expected" => o.kase.expect,
         "observed" => {"status" => o.status, "intent" => o.intent, "params" => o.params}, "slot_misses" => o.slot_misses,
         "false_mutation" => o.false_mutation, "foreign_account" => o.foreign_account}
      end

      def store!(result, started, actor_id, persist_diagnostics)
        EvalRun.create!(corpus_version: result.corpus_version, split: result.split.first(16), subject: result.subject.first(80), status: "finished",
          cases: result.metrics["cases"], metrics: result.metrics, by_family: result.by_family, by_locale: result.by_locale,
          failures: persist_diagnostics ? result.failures.first(200) : [], gate_passed: result.gate_violations(Gate::FLOORS).empty?, actor_id: actor_id, started_at: started, finished_at: Time.current)
      end
    end
  end
end
