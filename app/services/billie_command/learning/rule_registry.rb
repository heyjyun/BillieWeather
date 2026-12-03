module BillieCommand
  module Learning
    # Where System 1 gets its rules. Seed rules (config/billie_command/seed_rules.yml) are synced into
    # billie_command_rules as versioned, active rules; learned rules join through the lifecycle (RuleLifecycle).
    # Active and shadow sets are cached per process and re-read when the rules table changes (checked at most every
    # REFRESH seconds), so disabling or rolling back a rule takes effect without a redeploy.
    module RuleRegistry
      SEED_PATH = Rails.root.join("config/billie_command/seed_rules.yml")
      REFRESH = 30

      Loaded = Data.define(:definition, :version, :id)

      module_function

      def seed_definitions
        @seed ||= YAML.safe_load_file(SEED_PATH).fetch("rules").map { |raw| SystemOne::RuleDefinition.validate!(raw) }.freeze
      end

      def seed_version = YAML.safe_load_file(SEED_PATH).fetch("version")

      # Idempotent: creates version 1 of each seed rule, or a new active version when the seed changed (the
      # previous version is retired). Returns the number of rules created.
      def sync_seed!(actor_id: nil)
        created = 0
        seed_definitions.each do |definition|
          digest = SystemOne::RuleDefinition.digest(definition)
          Rule.with_version_lock(definition.fetch("rule_key")) do
            versions = Rule.where(rule_key: definition["rule_key"]).lock.order(:version).to_a
            next if versions.any? { |rule| rule.definition_digest == digest && rule.provenance["source"] == "seed" }
            rule = Rule.create!(rule_key: definition["rule_key"], version: (versions.last&.version || 0) + 1, intent: definition["intent"],
              locales: definition["locales"], status: "active", risk_class: Registry.fetch(definition["intent"]).risk, definition: definition,
              definition_digest: digest, provenance: {"source" => "seed", "seed_version" => seed_version}, promoted_at: Time.current)
            RuleEvent.create!(rule: rule, action: "activated", from_status: nil, to_status: "active", reason: "seed", actor_id: actor_id, created_at: Time.current)
            versions.select { |old| old.status == "active" }.each do |old|
              old.update!(status: "retired", status_reason: "superseded by v#{rule.version}")
              RuleEvent.create!(rule: old, action: "retired", from_status: "active", to_status: "retired", reason: "superseded by v#{rule.version}", data: {superseded_by_version: rule.version}, actor_id: actor_id, created_at: Time.current)
            end
            created += 1
          end
        end
        invalidate!
        created
      end

      def active = load_set("active")
      def shadow = load_set("shadow")

      def invalidate!
        @cache = nil
        @checked_at = nil
      end

      def load_set(status)
        refresh!
        @cache.fetch(status)
      end

      def refresh!
        return if @cache && @checked_at && (monotonic - @checked_at) < REFRESH
        revision = Rule.pick(Arel.sql("count(*)"), Arel.sql("max(updated_at)"))
        if @cache.nil? || revision != @revision
          rules = Rule.where(status: %w[active shadow]).order(:rule_key, :version).to_a
          @cache = if rules.empty? && (revision.first.zero? || !Rule.where("provenance->>'source' = 'seed'").exists?)
            # No synced rules (fresh database, tests): the seed rules, in memory, are the active set.
            {"active" => seed_definitions.map { |definition| Loaded.new(definition: definition, version: 1, id: nil) }, "shadow" => []}
          else
            pairs = rules.filter_map do |rule|
              [rule.status, Loaded.new(definition: SystemOne::RuleDefinition.validate!(rule.definition), version: rule.version, id: rule.id)]
            rescue SystemOne::RuleDefinition::Invalid => error
              Rails.logger.warn("[billie_command] rule #{rule.id} ignored: #{error.message}")
              nil
            end
            by_status = pairs.group_by(&:first).transform_values { |list| list.map(&:last) }
            {"active" => by_status.fetch("active", []), "shadow" => by_status.fetch("shadow", [])}
          end
          @revision = revision
        end
        @checked_at = monotonic
      rescue ActiveRecord::StatementInvalid
        # The database may contain emergency disables. Fall back to abstention
        # while the registry is unavailable and recheck on the next refresh.
        @cache = {"active" => [], "shadow" => []}
        @revision = nil
        @checked_at = monotonic
      end

      def monotonic = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    end
  end
end
