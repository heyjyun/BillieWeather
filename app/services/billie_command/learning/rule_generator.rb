require "digest"

module BillieCommand
  module Learning
    # Generates candidate rules from discovered patterns (Phase 7.5). A candidate is DATA: the seed rule of the
    # same intent is the template (same requirements, forbids and parameter mapping) and the discovered literal
    # keywords are added. Every candidate is validated by SystemOne::RuleDefinition (mutation candidates keep the
    # mandatory negation/hypothetical/quotation forbids), deduplicated by definition digest, and stored with status
    # "candidate". Nothing generated here is ever executable code or a regular expression.
    class RuleGenerator
      GENERATOR_VERSION = "rg-1"
      PRIORITY = 40 # below every seed rule: a learned rule never overrides a seed rule's decision

      def initialize(report, actor_id: nil)
        @report = report
        @actor_id = actor_id
      end

      # Returns the candidate Rule records created (at most `limit`).
      def call(limit: 10)
        created = []
        @report.keywords.each do |intent, words|
          break if created.size >= limit
          base = RuleRegistry.seed_definitions.find { |d| d["intent"] == intent }
          next unless base
          raw = base.merge("rule_key" => key_for(intent, words), "priority" => PRIORITY, "any_keywords" => words, "examples" => examples_for(intent))
          definition = begin
            SystemOne::RuleDefinition.validate!(raw)
          rescue SystemOne::RuleDefinition::Invalid => error
            Rails.logger.info("[billie_command] candidate for #{intent} rejected: #{error.message}")
            next
          end
          digest = SystemOne::RuleDefinition.digest(definition)
          Rule.with_version_lock(definition.fetch("rule_key")) do
            family = Rule.where(rule_key: definition.fetch("rule_key"))
            next if family.exists?(definition_digest: digest)
            rule = Rule.create!(rule_key: definition["rule_key"], version: family.maximum(:version).to_i + 1, intent: intent, locales: definition["locales"], status: "candidate",
              risk_class: Registry.fetch(intent).risk, definition: definition, definition_digest: digest,
              provenance: {"source" => "learned", "generator" => GENERATOR_VERSION, "based_on" => base["rule_key"], "samples" => support(intent),
                           "cross_user" => Policy.cross_user?})
            RuleEvent.create!(rule: rule, action: "created", to_status: "candidate", reason: "generated from #{support(intent)} sanitized samples",
              actor_id: @actor_id, data: {"keywords" => words}, created_at: Time.current)
            created << rule
          end
        end
        created
      end

      private

      def key_for(intent, words) = "learned_#{intent.tr(".", "_")}_#{Digest::SHA256.hexdigest(words.sort.join("|")).first(8)}"
      def support(intent) = @report.groups.select { |g| g.intent == intent }.sum(&:count)
      def examples_for(intent) = @report.groups.select { |g| g.intent == intent }.flat_map(&:templates).first(10)
    end
  end
end
