module BillieCommand
  module Learning
    # Rule lifecycle (Phase 7.8 / 8.5–8.6). Every change of status is one of TRANSITIONS, has a reason, and is
    # written as a RuleEvent with its actor and evidence. Activation retires the previously active version of the
    # same rule_key; rollback disables a problematic active rule and restores the previous validated version.
    # Rule changes never touch financial records and never re-run past commands; the registry cache is
    # invalidated so the change applies without a redeploy.
    module RuleLifecycle
      TRANSITIONS = {
        "candidate" => %w[evaluating disabled],
        "evaluating" => %w[shadow candidate disabled],
        "shadow" => %w[eligible candidate disabled],
        "eligible" => %w[active shadow disabled],
        "active" => %w[disabled retired],
        "disabled" => %w[candidate],
        "retired" => %w[]
      }.freeze
      ACTION = {"evaluating" => "evaluated", "shadow" => "shadowed", "eligible" => "promoted", "active" => "activated",
                "disabled" => "disabled", "retired" => "retired", "candidate" => "restored"}.freeze

      class Refused < StandardError; end

      module_function

      def allowed?(rule, to) = TRANSITIONS.fetch(rule.status, []).include?(to)

      # actor_id: the administrator who decided (nil for the learning job). Mutation-risk rules are activated
      # only by an administrator (Evals::PromotionPolicy.auto_activate? is false for them).
      def transition!(rule, to, reason:, actor_id: nil, evidence: {})
        raise Refused, "a reason is required" if reason.to_s.strip.empty?
        Rule.with_version_lock(rule.rule_key) do
          rule.lock!
          raise Refused, "#{rule.status} → #{to} is not allowed" unless allowed?(rule, to)
          if to == "active" && actor_id.nil? && !Evals::PromotionPolicy.auto_activate?(rule)
            raise Refused, "#{rule.risk_class}-risk rules are activated only by an administrator"
          end
          from = rule.status
          if to == "active"
            Rule.where(rule_key: rule.rule_key, status: "active").where.not(id: rule.id).lock.each do |old|
              old.update!(status: "retired", status_reason: "superseded by v#{rule.version}")
              event(old, "retired", "active", "retired", "superseded by v#{rule.version}", actor_id, {superseded_by_version: rule.version})
            end
          end
          rule.update!(status: to, status_reason: reason.to_s.first(200), promoted_at: (to == "active") ? Time.current : rule.promoted_at,
            disabled_at: (to == "disabled") ? Time.current : rule.disabled_at)
          evidence = evidence.to_h.stringify_keys.merge("manual_retirement" => true) if to == "retired"
          event(rule, ACTION.fetch(to), from, to, reason, actor_id, evidence)
        end
        RuleRegistry.invalidate!
        rule
      end

      # Disables an active rule and re-activates the most recent earlier version of the same rule_key that was
      # active before and still validates. Without one, the rule is only disabled (other rules and System 2 take over).
      def rollback!(rule, reason:, actor_id: nil)
        raise Refused, "a reason is required" if reason.to_s.strip.empty?
        restored = nil
        Rule.with_version_lock(rule.rule_key) do
          rule.lock!
          raise Refused, "only an active rule can be rolled back" unless rule.status == "active"
          rule.update!(status: "disabled", status_reason: "rolled back: #{reason}".first(200), disabled_at: Time.current)
          event(rule, "rolled_back", "active", "disabled", reason, actor_id, {})
          previous = Rule.where(rule_key: rule.rule_key, status: "retired").where("version < ?", rule.version).order(version: :desc)
            .find do |candidate|
              superseded?(candidate) && candidate.events.where(action: "activated").exists? && valid?(candidate)
            end
          if previous
            previous.update!(status: "active", status_reason: "restored by rollback of v#{rule.version}", promoted_at: Time.current, disabled_at: nil)
            event(previous, "activated", previous.status_before_last_save, "active", "restored by rollback of v#{rule.version}: #{reason}", actor_id, {})
            restored = previous
          end
        end
        RuleRegistry.invalidate!
        restored
      end

      def superseded?(candidate)
        retirement = candidate.events.where(action: "retired").order(id: :desc).first
        return false unless retirement && !retirement.data["manual_retirement"]
        retirement.data.key?("superseded_by_version") || retirement.reason.to_s.match?(/\Asuperseded by v\d+\z/)
      end

      def valid?(rule)
        SystemOne::RuleDefinition.validate!(rule.definition)
        true
      rescue SystemOne::RuleDefinition::Invalid
        false
      end

      def event(rule, action, from, to, reason, actor_id, evidence)
        RuleEvent.create!(rule: rule, action: action, from_status: from, to_status: to, reason: reason.to_s.first(200), actor_id: actor_id,
          data: evidence.to_h.deep_stringify_keys, created_at: Time.current)
        Rails.logger.info("[billie_command_rules] #{rule.label} #{from}→#{to} actor=#{actor_id.inspect} reason=#{reason.to_s.first(80).inspect}")
      end
    end
  end
end
