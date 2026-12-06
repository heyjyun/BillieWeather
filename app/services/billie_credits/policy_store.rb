module BillieCredits
  # Versioned, developer-edited policies (owner decision D04): rewards, ledger and pricing. Version 1 of
  # each kind is its PROVISIONAL seed file in config/billie_credits/; every save from the admin controls
  # is validated, stored as the next immutable version (billie_credit_policy_versions) and audited. The
  # newest version is in force. Reads are cached per process for a few seconds.
  module PolicyStore
    DIR = Rails.root.join("config/billie_credits")
    SEEDS = {"rewards" => "rewards.v1.json", "ledger" => "ledger.v1.json", "pricing" => "pricing.v1.json"}.freeze
    TTL = 5.seconds
    PROTECTED_FREE_FEATURES = %w[feedback_submission report_issue answer_and_earn correction system_learning].freeze

    @cache = {}
    @mutex = Mutex.new

    module_function

    def seed(kind) = (@seeds ||= SEEDS.to_h { |name, file| [name, JSON.parse(DIR.join(file).read, freeze: true)] }).fetch(kind.to_s)

    def settings(kind) = current(kind).fetch(:settings)

    def version(kind) = current(kind).fetch(:settings).fetch("version")

    def current(kind)
      kind = kind.to_s
      raise ArgumentError, "unknown policy kind" unless SEEDS.key?(kind)
      cached = @mutex.synchronize { @cache[kind] }
      return cached if cached && cached[:at] > TTL.ago
      row = PolicyVersion.where(kind: kind).order(version: :desc).first
      value = row ? {number: row.version, settings: deep_freeze(row.settings), at: Time.current} : {number: 1, settings: seed(kind), at: Time.current}
      @mutex.synchronize { @cache[kind] = value }
    rescue ActiveRecord::StatementInvalid
      {number: 1, settings: seed(kind), at: Time.current}
    end

    def reset! = @mutex.synchronize { @cache.clear }

    def history(kind)
      rows = PolicyVersion.where(kind: kind.to_s).order(version: :desc).limit(50).map do |row|
        {version: row.settings["version"], number: row.version, note: row.note, created_by_id: row.created_by_id, created_at: row.created_at.utc.iso8601}
      end
      rows + [{version: seed(kind)["version"], number: 1, note: "provisional seed (#{SEEDS.fetch(kind.to_s)})", created_by_id: nil, created_at: nil}]
    end

    # Save a new version. Only developers; the whole document is validated and the version label is
    # assigned by the server ("contributions/2", "ledger/2", "pricing/2", ...).
    def save!(kind:, settings:, actor:, note: nil)
      kind = kind.to_s
      raise Errors::Forbidden, "developer only" unless actor&.developer?
      raise Errors::Invalid, "unknown policy kind" unless SEEDS.key?(kind)
      settings = JSON.parse(JSON.generate(settings)) # plain JSON, string keys
      raise Errors::Invalid, "policy must be an object" unless settings.is_a?(Hash)
      problems = problems(kind, settings)
      raise Errors::Invalid, problems.first(5).join("; ") if problems.any?
      saved = PolicyVersion.transaction do
        PolicyVersion.connection.execute("SELECT pg_advisory_xact_lock(#{Zlib.crc32("billie_credit_policy:#{kind}")})")
        number = [PolicyVersion.where(kind: kind).maximum(:version).to_i, 1].max + 1
        prefix = seed(kind).fetch("version").split("/").first
        row = PolicyVersion.create!(kind: kind, version: number, settings: settings.merge("version" => "#{prefix}/#{number}"), note: note.to_s.first(500).presence,
          created_by_id: actor.id, created_at: Time.current)
        AuditEvent.record!(action: "policy.update", decision: "recorded", actor: actor, policy_version: row.settings["version"],
          details: {kind: kind, number: number, note: row.note})
        row
      end
      reset!
      saved
    end

    def problems(kind, s)
      send(:"#{kind}_problems", s)
    end

    def rewards_problems(s)
      errors = []
      required = %w[contribution_rewards_enabled eligibility activities quality_adjustment settlement limits duplicates review membership_change]
      errors << "missing #{(required - s.keys).join(", ")}" unless (required - s.keys).empty?
      return errors if errors.any?
      errors << "contribution_rewards_enabled must be true or false" unless [true, false].include?(s["contribution_rewards_enabled"])
      kinds = s.dig("eligibility", "honor_kinds")
      errors << "eligibility.honor_kinds must be a non-empty subset of #{Community::Honor::KINDS.join(", ")}" unless kinds.is_a?(Array) && kinds.any? && (kinds - Community::Honor::KINDS).empty?
      activities = s["activities"]
      unless activities.is_a?(Hash) && activities.any? && activities.all? { |key, units| key.match?(/\A[a-z][a-z0-9_]{0,39}\z/) && units.is_a?(Integer) && units.between?(0, 1_000_000) }
        errors << "activities must map snake_case names to integer units 0..1000000"
      end
      q = s["quality_adjustment"]
      errors << "quality_adjustment needs integer min_percent <= 0 <= max_percent within -100..100" unless q.is_a?(Hash) && q["min_percent"].is_a?(Integer) && q["max_percent"].is_a?(Integer) && q["min_percent"].between?(-100, 0) && q["max_percent"].between?(0, 100)
      st = s["settlement"]
      unless st.is_a?(Hash) && %w[manual_review automated].include?(st["mode"]) && st["auto_settle_activities"].is_a?(Array) &&
          activities.is_a?(Hash) && (st["auto_settle_activities"] - activities.keys).empty? && st["auto_settle_max_units"].is_a?(Integer) && st["auto_settle_max_units"] >= 0
        errors << "settlement needs mode manual_review|automated, auto_settle_activities from activities, integer auto_settle_max_units"
      end
      limits = s["limits"]
      required_limits = seed("rewards").fetch("limits").keys
      unless limits.is_a?(Hash) && required_limits.all? { |key| limits[key].is_a?(Integer) && limits[key].between?(0, 10_000_000) }
        errors << "limits needs non-negative integers for #{required_limits.join(", ")}"
      end
      errors << "duplicates.handling must be reject or review" unless %w[reject review].include?(s.dig("duplicates", "handling"))
      errors << "review.allow_self_review must be true or false" unless [true, false].include?(s.dig("review", "allow_self_review"))
      errors << "membership_change.issued_credits must be preserve" unless s.dig("membership_change", "issued_credits") == "preserve"
      errors << "membership_change.open_claims must be hold or reject" unless %w[hold reject].include?(s.dig("membership_change", "open_claims"))
      errors
    end

    def ledger_problems(s)
      errors = []
      sources = s["sources"]
      unless sources.is_a?(Hash) && sources.keys.sort == Grant::SOURCES.sort && sources.values.all? { |v| v.is_a?(Hash) && v["priority"].is_a?(Integer) && [true, false].include?(v["issuable"]) }
        return ["sources must list #{Grant::SOURCES.join(", ")} with integer priority and boolean issuable"]
      end
      errors << "purchased credits cannot be issuable: real-money purchase is not approved (D02)" if sources.dig("purchased", "issuable")
      errors << "contribution credits are issued only through reward claims" if sources.dig("contribution", "issuable")
      errors << "purchases.enabled must stay false: real-money purchase is not approved (D02)" unless s.dig("purchases", "enabled") == false
      errors << "subscription_allocations.enabled must be true or false" unless [true, false].include?(s.dig("subscription_allocations", "enabled"))
      expiry = s["expiry"]
      expiry_valid = expiry.is_a?(Hash) && [true, false].include?(expiry["enabled"]) && expiry["days_by_source"].is_a?(Hash) &&
        expiry["days_by_source"].keys.sort == Grant::SOURCES.sort && expiry["days_by_source"].values.all? { |d| d.nil? || (d.is_a?(Integer) && d.between?(1, 3650)) }
      errors << "expiry needs boolean enabled and days_by_source (null or 1..3650) for every source" unless expiry_valid
      r = s["reservations"]
      errors << "reservations needs integer default_ttl_seconds <= max_ttl_seconds <= 604800" unless r.is_a?(Hash) && r["default_ttl_seconds"].is_a?(Integer) && r["max_ttl_seconds"].is_a?(Integer) && r["default_ttl_seconds"].positive? && r["default_ttl_seconds"] <= r["max_ttl_seconds"] && r["max_ttl_seconds"] <= 604_800
      free = s["free_features"]
      errors << "free_features must keep #{PROTECTED_FREE_FEATURES.join(", ")} (feedback never consumes credits)" unless free.is_a?(Array) && (PROTECTED_FREE_FEATURES - free).empty? && free.all?(String)
      errors
    end

    def pricing_problems(s)
      errors = []
      errors << "active must be true or false" unless [true, false].include?(s["active"])
      features = s["features"]
      features_valid = features.is_a?(Hash) && features.all? { |key, v| key.match?(/\A[a-z0-9_.]{1,80}\z/) && v.is_a?(Hash) && (v.keys - %w[tier units]).empty? && v["tier"].is_a?(String) && (v["units"].nil? || (v["units"].is_a?(Integer) && v["units"].between?(0, 1_000_000))) }
      errors << "features must map feature keys to {tier, units} with integer units or null" unless features_valid
      extra = s.keys - %w[version status owner_decision active features]
      errors << "pricing holds credit units only; unexpected #{extra.join(", ")} (no money amounts or conversion rates)" if extra.any?
      errors << "free features cannot be priced" if features.is_a?(Hash) && features.keys.any? { |key| PROTECTED_FREE_FEATURES.include?(key) }
      errors
    end

    def deep_freeze(value)
      case value
      when Hash then value.each_value { |v| deep_freeze(v) }.freeze
      when Array then value.each { |v| deep_freeze(v) }.freeze
      else value.freeze
      end
    end

    private_class_method :rewards_problems, :ledger_problems, :pricing_problems, :deep_freeze
  end
end
