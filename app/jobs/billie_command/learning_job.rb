module BillieCommand
  # One bounded pass of the learning pipeline (Phase 7.6). Idempotent: rerunning it does the same or less work.
  #   1. seed rules synced (versioned)                      4. shadow summaries → promotion eligibility (PromotionPolicy)
  #   2. discovery over the allowed global samples           5. read-risk eligible rules activated automatically
  #   3. new candidates (≤ limit) evaluated offline → shadow 6. rule health: a learned rule whose shadow comparisons
  #                                                             differ on risk fields too often is disabled / rolled back
  # It never runs a command, never calls an AI provider, and reads templates only (no raw text exists).
  class LearningJob < ApplicationJob
    queue_as :default

    HEALTH_MIN = 10
    HEALTH_MAX_RISK_RATE = 0.05

    def perform(limit: 10, actor_id: nil)
      summary = Hash.new(0)
      summary[:seed_rules_created] = Learning::RuleRegistry.sync_seed!(actor_id: actor_id)
      known = Learning::RuleRegistry.active.flat_map { |r| r.definition["any_keywords"] }
      samples = Learning::Policy.global_scope.where("expires_at IS NULL OR expires_at > ?", Time.current).limit(5000)
      report = Learning::PatternDiscovery.new(samples, known_keywords: known).call
      summary[:conflicts] = report.conflicts.size
      summary[:candidates_created] = Learning::RuleGenerator.new(report, actor_id: actor_id).call(limit: limit).size
      pending_candidates.order(:id).limit(limit).each do |rule|
        digest = rule.definition_digest
        decision = Evals::PromotionPolicy.offline(rule)
        Rule.with_version_lock(rule.rule_key) do
          next unless rule.reload.definition_digest == digest && pending_candidates.exists?(rule.id)
          evidence = decision.evidence.merge("corpus" => Evals::Corpus::CURRENT, "digest" => digest, "reasons" => decision.reasons)
          Learning::RuleLifecycle.transition!(rule, "evaluating", reason: "offline evaluation", actor_id: actor_id, evidence: evidence)
          if decision.pass
            Learning::RuleLifecycle.transition!(rule, "shadow", reason: "offline evaluation passed", actor_id: actor_id, evidence: evidence)
            summary[:to_shadow] += 1
          else
            Learning::RuleLifecycle.transition!(rule, "candidate", reason: "offline evaluation: #{decision.reasons.join("; ")}".first(200), actor_id: actor_id, evidence: evidence)
            summary[:kept_candidate] += 1
          end
        end
      end
      Rule.where(status: "shadow").order(:id).limit(limit).each do |rule|
        decision = Evals::PromotionPolicy.eligible(rule)
        next unless decision.pass
        Learning::RuleLifecycle.transition!(rule, "eligible", reason: "promotion policy met", actor_id: actor_id, evidence: decision.evidence)
        summary[:to_eligible] += 1
      end
      Rule.where(status: "eligible", risk_class: "read").order(:id).limit(limit).each do |rule|
        Learning::RuleLifecycle.transition!(rule, "active", reason: "automatic activation (read-risk rule, policy met)", actor_id: actor_id)
        summary[:activated] += 1
      end
      health(summary, actor_id)
      summary
    end

    private

    def pending_candidates
      evaluated = RuleEvent.where(action: "evaluated").where("data->>'corpus' = ?", Evals::Corpus::CURRENT)
        .where("data->>'digest' = billie_command_rules.definition_digest")
      Rule.where(status: "candidate").where("provenance->>'source' = 'learned'").where.not(id: evaluated.select(:rule_id))
    end

    def health(summary, actor_id)
      Rule.where(status: %w[shadow active]).where("provenance->>'source' = 'learned'").find_each do |rule|
        compared = rule.shadow_results.where(outcome: %w[agree differ]).order(created_at: :desc).limit(200).to_a
        next if compared.size < HEALTH_MIN
        risky = compared.count { |r| Array(r.differences).any? { |d| d["risk"] } }
        next if risky.fdiv(compared.size) <= HEALTH_MAX_RISK_RATE
        reason = "health: #{risky}/#{compared.size} shadow comparisons differ on risk fields"
        if rule.status == "active"
          Learning::RuleLifecycle.rollback!(rule, reason: reason, actor_id: actor_id)
        else
          Learning::RuleLifecycle.transition!(rule, "disabled", reason: reason, actor_id: actor_id)
        end
        summary[:disabled_for_health] += 1
      end
    end
  end
end
