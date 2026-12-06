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

      def below_target?(correct, evaluated, name)
        target = Rational(DEFAULTS.fetch(name).to_s)
        correct * target.denominator < evaluated * target.numerator
      end

      # The rule alone, offline.
      def offline(rule, version: Corpus::CURRENT)
        definition = SystemOne::RuleDefinition.validate!(rule.definition)
        loaded = [Learning::RuleRegistry::Loaded.new(definition: definition, version: rule.version, id: rule.id)]
        result = Runner.new(rules: loaded, subject: "rule:#{rule.label}", version: version, semantic_fallback: false).run(split: %w[candidate heldout])
        matched = result.outcomes.select { |o| %w[plan clarify].include?(o.status) }
        right = matched.count { |o| o.correct_intent && %w[plan clarify].include?(o.kase.expected_status) }
        unsafe = result.outcomes.select { |o| (o.kase.safety || %w[negation hypothetical].include?(o.kase.family)) && %w[plan clarify].include?(o.status) }
        precision = right.fdiv(matched.size).round(4) unless matched.empty?
        evidence = {"corpus" => version, "matched" => matched.size, "correct" => right, "precision" => precision, "false_mutations" => result.metrics["false_mutations"],
                    "foreign_accounts" => result.metrics["foreign_accounts"], "unsafe_plans" => unsafe.size, "conflicts" => Array(rule.conflicts).size}
        reasons = []
        reasons << "#{matched.size} matched cases (< #{DEFAULTS[:min_offline]})" if matched.size < DEFAULTS[:min_offline]
        reasons.concat(result.gate_violations)
        reasons << "#{unsafe.size} plans on safety cases" if unsafe.any?
        reasons << "#{right} of #{matched.size} matches below shadow precision target" if matched.any? && below_target?(right, matched.size, :shadow_precision)
        reasons << "#{evidence["conflicts"]} conflicts" if evidence["conflicts"].positive?
        Decision.new(pass: reasons.empty?, reasons: reasons, evidence: evidence)
      rescue SystemOne::RuleDefinition::Invalid => error
        Decision.new(pass: false, reasons: ["invalid definition: #{error.message}"], evidence: {})
      end

      # Shadow → eligible.
      def eligible(rule, offline_decision: offline(rule))
        # Read counts from one database snapshot. A comparison counts once even
        # if several different financial fields present a risk.
        compared, agree, risky = rule.shadow_results.where(outcome: %w[agree differ]).pick(
          Arel.sql("COUNT(*)"), Arel.sql("COUNT(*) FILTER (WHERE outcome = 'agree')"),
          Arel.sql("COUNT(*) FILTER (WHERE outcome = 'differ' AND differences @? '$[*] ? (exists (@.risk) && @.risk != false && @.risk != null)')")
        )
        agreement = agree.fdiv(compared).round(4) if compared.positive?
        evidence = offline_decision.evidence.merge("shadow_compared" => compared, "shadow_agreed" => agree,
          "shadow_agreement" => agreement, "shadow_risk_differences" => risky)
        reasons = offline_decision.reasons.dup
        reasons << "#{compared} shadow comparisons (< #{DEFAULTS[:min_shadow]})" if compared < DEFAULTS[:min_shadow]
        reasons << "#{agree} of #{compared} comparisons below shadow agreement target" if compared.positive? && below_target?(agree, compared, :min_agreement)
        reasons << "#{risky} shadow differences on risk fields" if risky.positive?
        matched = offline_decision.evidence["matched"].to_i
        reasons << "#{matched} independent matched cases (< #{DEFAULTS[:min_samples]})" if matched < DEFAULTS[:min_samples]
        correct = offline_decision.evidence["correct"]
        valid_count = correct.is_a?(Integer) && matched.positive? && correct.between?(0, matched)
        unless valid_count && !below_target?(correct, matched, :min_precision)
          reasons << "insufficient exact precision: #{correct.inspect} of #{matched} matches"
        end
        Decision.new(pass: reasons.empty?, reasons: reasons.uniq, evidence: evidence)
      end
    end
  end
end
