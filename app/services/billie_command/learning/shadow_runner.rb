module BillieCommand
  module Learning
    # Shadow mode (Phase 8.4): each rule in "shadow" status parses the same command while the authoritative route
    # (an active rule, the browser parser or System 2) stays in charge. The comparison covers intent, parameters,
    # date/period, currency and risk-relevant differences, and is stored WITHOUT the command text. Shadow rules
    # never execute anything and never cause an extra provider call.
    class ShadowRunner
      RISK_FIELDS = %w[amount currency account from_account to_account transaction_type date items].freeze

      def initialize(context:, user:, rules: nil)
        @context = context
        @user = user
        @rules = rules
      end

      # Returns the stored results (one per shadow rule).
      def compare(text, plan, route:, request: nil)
        rules = @rules || RuleRegistry.shadow
        return [] if rules.empty? || text.blank?
        features = SystemOne::Extractor.new.call(text)
        authoritative = plan["steps"].first
        rules.map do |loaded|
          engine = SystemOne::RuleEngine.new([{definition: loaded.definition, version: loaded.version}], today: @context.today, locale: @context.locale)
          match = engine.match(features)
          outcome, differences = if match.nil? then ["abstain", []]
          else diff(authoritative, match)
          end
          ShadowResult.create!(rule_id: loaded.id, command_request_id: request&.id, authoritative_route: route, outcome: outcome, differences: differences, created_at: Time.current)
        end
      end

      def diff(authoritative, match)
        differences = []
        differences << {"field" => "intent", "risk" => true} if match.intent != authoritative["intent"]
        if match.intent == authoritative["intent"]
          (match.parameters.keys | authoritative["parameters"].keys).each do |key|
            next if same?(match.parameters[key], authoritative["parameters"][key])
            differences << {"field" => key, "risk" => RISK_FIELDS.include?(key)}
          end
        end
        [differences.empty? ? "agree" : "differ", differences.first(20)]
      end

      # Amounts compare as decimals ("6.5" == "6.50"); everything else case-insensitively.
      def same?(a, b)
        return true if a.blank? && b.blank?
        return BigDecimal(a.to_s) == BigDecimal(b.to_s) if a.to_s.match?(/\A\d+(\.\d+)?\z/) && b.to_s.match?(/\A\d+(\.\d+)?\z/)
        a.to_s.strip.casecmp?(b.to_s.strip)
      rescue ArgumentError
        false
      end
    end
  end
end
