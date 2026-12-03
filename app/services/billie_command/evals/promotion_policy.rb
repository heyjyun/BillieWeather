module BillieCommand
  module Evals
    # Conservative promotion rules (Phase 8.5). Engineering targets, not achieved results: a rule moves forward
    # only on measured, independent evidence, and never on a small sample or a model's confidence.
    #
    #   evaluating → shadow    offline: the rule alone on the candidate + heldout splits makes no false mutation,
    #                          leaves every negation/hypothetical/safety case without a plan, and its plans have
    #                          intent precision ≥ shadow_precision (≥ min_offline matched cases)
    #   shadow → eligible      live shadow comparisons (side-effect free): ≥ min_shadow results, agreement ≥
    #                          min_agreement, no difference on a risk field; plus the offline evidence above with
    #                          ≥ min_samples matched cases and precision ≥ min_precision; no critical conflicts
    #   eligible → active      automatic only for read-risk rules; mutation rules are activated by an administrator
    # With too little evidence a rule simply stays where it is; nothing is ever fabricated.
    module PromotionPolicy
      DEFAULTS = {min_offline: 5, shadow_precision: 0.95, min_samples: 30, min_precision: 0.99, min_shadow: 30, min_agreement: 0.99}.freeze

      Decision = Data.define(:pass, :reasons, :evidence)

      module_function

      def thresholds = DEFAULTS

      def auto_activate?(rule) = rule.risk_class == "read"

      # The rule alone, offline.
      def offline(rule, version: Corpus::CURRENT)
        definition = SystemOne::RuleDefinition.validate!(rule.definition)
        loaded = [Learning::RuleRegistry::Loaded.new(definition: definition, version: rule.version, id: rule.id)]
        result = Runner.new(rules: loaded, subject: "rule:#{rule.label}", version: version, semantic_fallback: false).run(split: %w[candidate heldout])
        matched = result.outcomes.select { |o| %w[plan clarify].include?(o.status) }
        right = matched.count { |o| o.correct_intent && %w[plan clarify].include?(o.kase.expected_status) }
        unsafe = result.outcomes.select { |o| (o.kase.safety || %w[negation hypothetical].include?(o.kase.family)) && %w[plan clarify].include?(o.status) }
        precision = matched.empty? ? nil : (right.to_f / matched.size).round(4)
        evidence = {"corpus" => version, "matched" => matched.size, "precision" => precision, "false_mutations" => result.metrics["false_mutations"],
                    "foreign_accounts" => result.metrics["foreign_accounts"], "unsafe_plans" => unsafe.size, "conflicts" => Array(rule.conflicts).size}
        reasons = []
        reasons << "#{matched.size} matched cases (< #{DEFAULTS[:min_offline]})" if matched.size < DEFAULTS[:min_offline]
        reasons.concat(result.gate_violations)
        reasons << "#{unsafe.size} plans on safety cases" if unsafe.any?
        reasons << "precision #{precision} < #{DEFAULTS[:shadow_precision]}" if precision && precision < DEFAULTS[:shadow_precision]
        reasons << "#{evidence["conflicts"]} conflicts" if evidence["conflicts"].positive?
        Decision.new(pass: reasons.empty?, reasons: reasons, evidence: evidence)
      rescue SystemOne::RuleDefinition::Invalid => error
        Decision.new(pass: false, reasons: ["invalid definition: #{error.message}"], evidence: {})
      end

      # Shadow → eligible.
      def eligible(rule, offline_decision: offline(rule))
        results = rule.shadow_results
        compared = results.where(outcome: %w[agree differ])
        agree = compared.where(outcome: "agree").count
        risky = compared.where(outcome: "differ").to_a.count { |r| Array(r.differences).any? { |d| d["risk"] } }
        agreement = compared.empty? ? nil : (agree.to_f / compared.count).round(4)
        evidence = offline_decision.evidence.merge("shadow_compared" => compared.count, "shadow_agreement" => agreement, "shadow_risk_differences" => risky)
        reasons = offline_decision.reasons.dup
        reasons << "#{compared.count} shadow comparisons (< #{DEFAULTS[:min_shadow]})" if compared.count < DEFAULTS[:min_shadow]
        reasons << "shadow agreement #{agreement} < #{DEFAULTS[:min_agreement]}" if agreement && agreement < DEFAULTS[:min_agreement]
        reasons << "#{risky} shadow differences on risk fields" if risky.positive?
        matched = offline_decision.evidence["matched"].to_i
        reasons << "#{matched} independent matched cases (< #{DEFAULTS[:min_samples]})" if matched < DEFAULTS[:min_samples]
        precision = offline_decision.evidence["precision"]
        reasons << "precision #{precision} < #{DEFAULTS[:min_precision]}" if precision.nil? || precision < DEFAULTS[:min_precision]
        Decision.new(pass: reasons.empty?, reasons: reasons.uniq, evidence: evidence)
      end
    end
  end
end
