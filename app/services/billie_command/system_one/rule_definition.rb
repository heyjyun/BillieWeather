require "digest"

module BillieCommand
  module SystemOne
    # The data format of a System 1 rule, and its validator. A rule is pure data: which extracted features it
    # requires or forbids, literal keywords, and how registered parameters are filled from extracted slots.
    # No regular expressions, code, SQL or URLs can be expressed, and size limits bound evaluation cost, so a
    # generated (Phase 7) or edited rule cannot exhaust resources or reach anything outside the Registry.
    #
    #   rule_key: expense_quick_entry
    #   intent: transaction.create            # must be registered
    #   locales: ["*"]                        # or e.g. ["zh-CN", "zh-TW"]
    #   priority: 50                          # higher wins; equal priorities with different intents → no match
    #   require: [single_amount]              # FEATURES
    #   forbid: [negation, question, ...]     # FEATURES
    #   any_verbs: [expense]                  # VERBS (at least one present)
    #   none_verbs: [income, transfer]
    #   any_keywords: ["花了多少", "spent"]   # literal text (at least one present)
    #   none_keywords: [...]
    #   max_remainder: 30                     # leftover characters allowed (coverage)
    #   emit: {transaction_type: "=expense", amount: "$amount", ...}   # "=literal" or "$slot"
    #   examples: ["午饭25刀"]                # documentation + semantic matcher exemplars
    module RuleDefinition
      FEATURES = %w[amount single_amount multiple_amounts no_amount date period horizon page category_target category_hint account
        transfer_accounts negation question hypothetical correction quoted_only query_text recat_query].freeze
      VERBS = %w[expense income transfer recategorize delete update navigate query].freeze
      SLOTS = %w[amount currency date period horizon page merchant description category_hint category_target account
        from_account to_account items query_text recat_query recat_period min_amount group_by].freeze
      KEYS = %w[rule_key intent locales priority require forbid any_verbs none_verbs any_keywords none_keywords max_remainder emit examples].freeze
      MAX_KEYWORDS = 80
      MAX_KEYWORD_LENGTH = 40
      MAX_EXAMPLES = 30

      class Invalid < StandardError; end

      module_function

      # Returns a frozen, normalized definition or raises Invalid.
      def validate!(raw)
        raise Invalid, "not a hash" unless raw.is_a?(Hash)
        data = raw.transform_keys(&:to_s)
        unknown = data.keys - KEYS
        raise Invalid, "unknown keys #{unknown.join(",")}" if unknown.any?
        raise Invalid, "rule_key" unless data["rule_key"].is_a?(String) && data["rule_key"].match?(/\A[a-z0-9_]{3,60}\z/)
        command = Registry.fetch(data["intent"])
        raise Invalid, "intent #{data["intent"].inspect} is not registered" unless command
        list = ->(key, allowed = nil) {
          value = Array(data[key])
          raise Invalid, "#{key} must be a list of strings" unless value.all?(String)
          raise Invalid, "#{key}: unknown #{(value - allowed).join(",")}" if allowed && (value - allowed).any?
          value
        }
        keywords = list.call("any_keywords") + list.call("none_keywords")
        raise Invalid, "too many keywords" if keywords.size > MAX_KEYWORDS
        raise Invalid, "keyword too long or empty" if keywords.any? { |k| k.strip.empty? || k.length > MAX_KEYWORD_LENGTH }
        emit = data["emit"].is_a?(Hash) ? data["emit"].transform_keys(&:to_s) : {}
        emit.each do |param, source|
          raise Invalid, "emit: #{param} is not a parameter of #{command.id}" unless command.param(param)
          raise Invalid, "emit: #{param} must be \"=literal\" or \"$slot\"" unless source.is_a?(String) && source.match?(/\A(=.{1,40}|\$[a-z_]+(\|\$[a-z_]+)*)\z/)
          source.scan(/\$([a-z_]+)/).flatten.each { |slot| raise Invalid, "emit: unknown slot #{slot}" unless SLOTS.include?(slot) }
        end
        mutation_without_amount = command.mutation? && command.param("amount")&.required && !list.call("require").intersect?(%w[amount single_amount multiple_amounts])
        raise Invalid, "a #{command.id} rule must require an amount" if mutation_without_amount && command.id != "transaction.batch_create"
        if command.mutation?
          missing = %w[negation hypothetical quoted_only] - list.call("forbid")
          raise Invalid, "a mutation rule must forbid #{missing.join(", ")}" if missing.any?
        end
        {
          "rule_key" => data["rule_key"], "intent" => command.id, "locales" => list.call("locales").presence || ["*"],
          "priority" => Integer(data["priority"] || 50).clamp(0, 100),
          "require" => list.call("require", FEATURES), "forbid" => list.call("forbid", FEATURES),
          "any_verbs" => list.call("any_verbs", VERBS), "none_verbs" => list.call("none_verbs", VERBS),
          "any_keywords" => list.call("any_keywords").map(&:downcase), "none_keywords" => list.call("none_keywords").map(&:downcase),
          "max_remainder" => data["max_remainder"] && Integer(data["max_remainder"]).clamp(0, 200),
          "emit" => emit, "examples" => list.call("examples").first(MAX_EXAMPLES)
        }.compact.freeze
      rescue ArgumentError, TypeError => error
        raise Invalid, error.message
      end

      def digest(definition) = Digest::SHA256.hexdigest(JSON.generate(definition.except("examples").sort.to_h))
    end
  end
end
